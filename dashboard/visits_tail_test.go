package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type fakeCF struct {
	mu      sync.Mutex
	created int
	deleted []string
	server  *httptest.Server
	life    time.Duration
	silent  bool
	wsProto string
}

func (f *fakeCF) visit(ray string) []byte {
	line, _ := json.Marshal(map[string]any{"msg": "visit", "path": "/", "cf": map[string]string{"cf-ray": ray}})
	other, _ := json.Marshal(map[string]any{"msg": "other", "ray": "other-shared"})
	msg, _ := json.Marshal(map[string]any{
		"logs": []any{map[string]any{"message": []any{string(line)}}, map[string]any{"message": []any{"not a visit"}},
			map[string]any{"message": []any{string(other)}}},
		"event": map[string]any{"request": map[string]any{"url": "https://example.com/"}},
	})
	return msg
}

func (f *fakeCF) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/tails"):
		f.mu.Lock()
		f.created++
		n := f.created
		f.mu.Unlock()
		scheme := cmp.Or(f.wsProto, "wss")
		rest := strings.TrimPrefix(strings.TrimPrefix(f.server.URL, "https"), "http")
		url := scheme + rest + fmt.Sprintf("/ws/%d", n)
		fmt.Fprintf(w, `{"result":{"id":"t%d","url":%q,"expires_at":%q}}`, n, url, time.Now().Add(cmp.Or(f.life, 500*time.Millisecond)).Format(time.RFC3339Nano))
	case r.Method == http.MethodDelete:
		f.mu.Lock()
		f.deleted = append(f.deleted, r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:])
		f.mu.Unlock()
	case strings.HasPrefix(r.URL.Path, "/ws/"):
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"trace-v1"}})
		if err != nil {
			return
		}
		ctx := r.Context()
		if _, hello, err := conn.Read(ctx); err != nil || string(hello) != `{"debug":false}` {
			conn.Close(websocket.StatusPolicyViolation, "no hello")
			return
		}
		conn.Write(ctx, websocket.MessageText, f.visit("shared"))
		conn.Write(ctx, websocket.MessageText, f.visit("ray-"+strings.TrimPrefix(r.URL.Path, "/ws/")))
		conn.Write(ctx, websocket.MessageText, []byte(`{"event":{"type":"overload","message":"sampling"},"logs":[]}`))
		if !f.silent {
			ctx = conn.CloseRead(ctx)
		}
		<-ctx.Done()
	default:
		http.NotFound(w, r)
	}
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func useTestCFClient(t *testing.T, srv *httptest.Server) {
	t.Helper()
	oldAPI, oldClient := cfAPI, cfHTTPClient
	c := *srv.Client()
	c.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	cfAPI = srv.URL
	cfHTTPClient = &c
	t.Cleanup(func() {
		cfAPI = oldAPI
		cfHTTPClient = oldClient
	})
}

func TestTailRenewsBeforeExpiryAndWritesEachVisitOnce(t *testing.T) {
	f := &fakeCF{}
	f.server = httptest.NewTLSServer(f)
	defer f.server.Close()
	useTestCFClient(t, f.server)

	var out syncBuffer
	tl := &tailer{worker: "citrine-shield", token: "x", account: "acct", out: &out, seen: map[string]time.Time{}, lines: make(chan []byte, 64)}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	if err := tl.run(ctx); err != nil {
		t.Fatal(err)
	}

	f.mu.Lock()
	created, deleted := f.created, len(f.deleted)
	f.mu.Unlock()
	if created < 3 {
		t.Fatalf("made %d tails in 1.5s of 0.5s ones; it isn't renewing", created)
	}
	if deleted != created {
		t.Fatalf("made %d tails but deleted %d", created, deleted)
	}
	got := out.String()
	if n := strings.Count(got, `"shared"`); n != 1 {
		t.Fatalf("the same ray was written %d times:\n%s", n, got)
	}
	if strings.Contains(got, "not a visit") || strings.Contains(got, "sampling") {
		t.Fatalf("wrote something that isn't a visit:\n%s", got)
	}
	if strings.Contains(got, "other-shared") {
		t.Fatalf("wrote another message as a visit:\n%s", got)
	}
	for i := 1; i <= created-1; i++ {
		if !strings.Contains(got, fmt.Sprintf(`"ray-%d"`, i)) {
			t.Fatalf("missed tail %d's visit:\n%s", i, got)
		}
	}
}

func TestTailReopensWhenPingsGoUnanswered(t *testing.T) {
	defer func(every, wait time.Duration) { pingEvery, pongWait = every, wait }(pingEvery, pongWait)
	pingEvery, pongWait = 20*time.Millisecond, 20*time.Millisecond
	for _, silent := range []bool{false, true} {
		f := &fakeCF{life: time.Hour, silent: silent}
		f.server = httptest.NewTLSServer(f)
		useTestCFClient(t, f.server)
		tl := &tailer{worker: "citrine-shield", token: "x", account: "acct", out: &syncBuffer{}, seen: map[string]time.Time{}, lines: make(chan []byte, 64)}
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		if err := tl.run(ctx); err != nil {
			t.Fatal(err)
		}
		cancel()
		f.mu.Lock()
		created, deleted := f.created, len(f.deleted)
		f.mu.Unlock()
		f.server.Close()
		switch {
		case silent && created < 3:
			t.Fatalf("made %d tails in 0.5s of a peer that never answers a ping", created)
		case !silent && created != 1:
			t.Fatalf("made %d tails of one that answers its pings", created)
		case deleted != created:
			t.Fatalf("made %d tails but deleted %d", created, deleted)
		}
	}
}

func TestTailRejectsNonWSSURL(t *testing.T) {
	f := &fakeCF{wsProto: "ws"}
	f.server = httptest.NewTLSServer(f)
	defer f.server.Close()
	useTestCFClient(t, f.server)

	tl := &tailer{worker: "citrine-shield", token: "x", account: "acct", out: &syncBuffer{}, seen: map[string]time.Time{}, lines: make(chan []byte, 1)}
	_, _, err := tl.open(context.Background())
	if err == nil || !strings.Contains(err.Error(), "non-wss") {
		t.Fatalf("want non-wss error, got %v", err)
	}
	f.mu.Lock()
	deleted := len(f.deleted)
	f.mu.Unlock()
	if deleted != 1 {
		t.Fatalf("tail session leaked on rejected ws:// URL: deleted=%d", deleted)
	}
}

func TestCFClientDisablesRedirects(t *testing.T) {
	redirected := false
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/target" {
			redirected = true
			w.WriteHeader(http.StatusOK)
			return
		}
		http.Redirect(w, r, "/target", http.StatusFound)
	}))
	defer srv.Close()
	useTestCFClient(t, srv)

	err := cfCall(context.Background(), "secret-token", http.MethodGet, "/zones/z1", nil, nil)
	if err == nil {
		t.Fatal("cfCall unexpectedly succeeded on redirect")
	}
	if redirected {
		t.Fatal("cfCall followed redirect and risked leaking bearer token")
	}
}

func TestTailStopsOnARefusedToken(t *testing.T) {
	defer func(old string) { cfAPI = old }(cfAPI)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"success":false}`, http.StatusForbidden)
	}))
	defer srv.Close()
	cfAPI = srv.URL
	tl := &tailer{worker: "citrine-shield", token: "x", account: "acct", out: &syncBuffer{}, seen: map[string]time.Time{}, lines: make(chan []byte, 1)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := tl.run(ctx); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("want a 403 error, got %v", err)
	}
}

func TestTheDashboardReadsTheWorkersLine(t *testing.T) {
	line := `{"msg":"visit","time":"2026-11-07T21:25:49.607Z","status":200,"method":"GET","host":"example.com","path":"/a","userAgent":"UA","referer":"","cf":{"cf-connecting-ip":"10.0.0.1","cf-ipcountry":"US","cf-ray":"r1"}}`
	v := parseVisits(strings.NewReader(line + "\n" + line + "\n"))
	if v.requests != 2 || len(v.visitors) != 1 {
		t.Fatalf("got %+v", v)
	}
	if vis := v.visitors[0]; vis.ip != "10.0.0.1" || vis.country != "US" || vis.agent != "UA" || vis.status != 200 {
		t.Fatalf("got %+v", vis)
	}
}

func TestAGapBetweenCloudflareAndTheLogShows(t *testing.T) {
	now := time.Now()
	logged := visits{visitors: []visitor{{last: now.Add(-time.Hour)}, {last: now.Add(-2 * time.Hour)}}}
	cases := []struct {
		name   string
		served time.Time
		v      visits
		missed bool
	}{
		{"served after the newest logged visit", now.Add(-30 * time.Minute), logged, true},
		{"served just around it", now.Add(-55 * time.Minute), logged, false},
		{"nothing served", time.Time{}, logged, false},
		{"served, with an empty log", now.Add(-time.Hour), visits{}, true},
	}
	for _, c := range cases {
		if _, missed := missedSince(traffic{lastServed: c.served}, c.v); missed != c.missed {
			t.Errorf("%s: missed=%v, want %v", c.name, missed, c.missed)
		}
	}
}

func TestTrafficKnowsWhenItLastServed(t *testing.T) {
	b := []byte(`{"data":{"viewer":{"zones":[{"hist":[
		{"count":3,"dimensions":{"t":"2026-11-07T10:00:00Z"}},
		{"count":1,"dimensions":{"t":"2026-11-07T11:30:00Z"}}],
		"fetched":[{"dimensions":{"t":"2026-11-07T11:15:42Z"}}]}]}}}`)
	since, _ := time.Parse(time.RFC3339, "2026-11-07T00:00:00Z")
	tr, err := parseTraffic(b, since, 24*time.Hour, 48, false)
	if err != nil {
		t.Fatal(err)
	}
	if want, _ := time.Parse(time.RFC3339, "2026-11-07T11:15:42Z"); !tr.lastServed.Equal(want) {
		t.Fatalf("lastServed = %v", tr.lastServed)
	}
}

func TestParseVisitsHandlesOutOfOrderTimestamps(t *testing.T) {
	newer := `{"msg":"visit","time":"2026-11-07T22:00:00Z","status":200,"method":"GET","host":"example.com","path":"/new","userAgent":"NewUA","referer":"","cf":{"cf-connecting-ip":"10.0.0.1","cf-ipcountry":"US","cf-ray":"r2"}}`
	older := `{"msg":"visit","time":"2026-11-07T21:00:00Z","status":404,"method":"GET","host":"example.com","path":"/old","userAgent":"OldUA","referer":"","cf":{"cf-connecting-ip":"10.0.0.1","cf-ipcountry":"US","cf-ray":"r1"}}`
	v := parseVisits(strings.NewReader(newer + "\n" + older + "\n"))
	if len(v.visitors) != 1 || v.totalVisitors != 1 {
		t.Fatalf("got %+v", v)
	}
	vis := v.visitors[0]
	if vis.agent != "NewUA" || vis.status != 200 || !vis.first.Before(vis.last) {
		t.Fatalf("out-of-order log corrupted visitor: %+v", vis)
	}
}

func TestIsBotClassifiesCrawlersAndLeavesBrowsersAlone(t *testing.T) {
	bots := []string{
		"",
		"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
		"Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z Mobile Safari/537.36 (compatible; Google-InspectionTool/1.0;)",
		"Mozilla/5.0 (compatible; Google-Site-Verification/1.0)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
		"facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
		"Twitterbot/1.0",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
		"WhatsApp/2.23.20.0",
		"curl/8.7.1",
	}
	for _, ua := range bots {
		if !isBot(ua) {
			t.Errorf("isBot(%q) = false, want true", ua)
		}
	}
	humans := []string{
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0",
		"com.apple.WebKit.Networking/8620.1.16.10.11 Network/4277.81.1",
		"MobileSafari/8620.1.16.10.11 CFNetwork/3826.400.120 Darwin/24.3.0",
	}
	for _, ua := range humans {
		if isBot(ua) {
			t.Errorf("isBot(%q) = true, want false", ua)
		}
	}
}

func TestParseVisitsSeparatesBotsAndPreservesHumansPastCap(t *testing.T) {
	var b strings.Builder
	base := time.Date(2026, 11, 7, 12, 0, 0, 0, time.UTC)
	fmt.Fprintf(&b, `{"msg":"visit","time":%q,"status":200,"method":"GET","host":"example.com","path":"/","userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15","referer":"","cf":{"cf-connecting-ip":"198.51.100.1","cf-ipcountry":"US","cf-ray":"h1"}}`+"\n", base.Format(time.RFC3339))
	for i := 1; i <= 205; i++ {
		ts := base.Add(time.Duration(i) * time.Second)
		fmt.Fprintf(&b, `{"msg":"visit","time":%q,"status":200,"method":"GET","host":"example.com","path":"/","userAgent":"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)","referer":"","cf":{"cf-connecting-ip":"66.249.66.%d","cf-ipcountry":"US","cf-ray":"b%d"}}`+"\n", ts.Format(time.RFC3339), i, i)
	}
	v := parseVisits(strings.NewReader(b.String()))
	if v.requests != 206 || v.totalVisitors != 206 || len(v.visitors) != 200 {
		t.Fatalf("all visits: reqs=%d total=%d len=%d", v.requests, v.totalVisitors, len(v.visitors))
	}
	if v.humanReqs != 1 || v.humanTotal != 1 || len(v.humans) != 1 || v.humans[0].ip != "198.51.100.1" {
		t.Fatalf("humans: reqs=%d total=%d list=%+v", v.humanReqs, v.humanTotal, v.humans)
	}
	if _, missed := missedSince(traffic{lastServed: base.Add(206 * time.Second)}, v); missed {
		t.Fatal("recent bot-only log entry falsely flagged a tail gap")
	}
}

func TestTrafficQueryAndParseRespectIncludeBots(t *testing.T) {
	qHuman := trafficQuery(24*time.Hour, false)
	if !strings.Contains(qHuman, `verifiedBotCategory: ""`) {
		t.Fatalf("default traffic query did not filter out verified bots:\n%s", qHuman)
	}
	qAll := trafficQuery(24*time.Hour, true)
	if strings.Contains(qAll, `verifiedBotCategory: ""`) {
		t.Fatalf("includeBots traffic query unexpectedly filtered out verified bots:\n%s", qAll)
	}

	b := []byte(`{"data":{"viewer":{"zones":[{
		"overview":[{"sum":{"requests":100,"visits":20,"pageViews":30,"bytes":5000,"cachedBytes":4000,"cachedRequests":80}}],
		"total":[{"count":12,"sum":{"visits":3,"edgeResponseBytes":1200},"ratio":{"status4xx":0.1,"status5xx":0.0}}],
		"histStopped":[{"count":10,"dimensions":{"t":"2026-11-07T10:00:00Z"}}],
		"cache":[
			{"count":8,"sum":{"edgeResponseBytes":900},"dimensions":{"label":"hit"}},
			{"count":4,"sum":{"edgeResponseBytes":300},"dimensions":{"label":"dynamic"}}
		],
		"bots":[
			{"count":50,"dimensions":{"label":"Search Engine Crawler"}},
			{"count":28,"dimensions":{"label":"AI Crawler"}}
		]
	}]}}}`)
	since, _ := time.Parse(time.RFC3339, "2026-11-07T00:00:00Z")

	human, err := parseTraffic(b, since, 24*time.Hour, 48, false)
	if err != nil {
		t.Fatal(err)
	}
	if human.requests != 12 || human.visits != 3 || human.bytes != 1200 || human.cachedReqs != 8 || human.cachedBytes != 900 || human.botReqs != 78 || human.overviewVisits != 20 {
		t.Fatalf("human traffic = %+v", human)
	}

	all, err := parseTraffic(b, since, 24*time.Hour, 48, true)
	if err != nil {
		t.Fatal(err)
	}
	if all.requests != 90 || all.visits != 20 || all.pageViews != 30 || all.bytes != 5000 || all.cachedReqs != 80 || all.cachedBytes != 4000 || all.botReqs != 78 {
		t.Fatalf("all traffic = %+v", all)
	}
}

func TestAllowedDTOFiltersBotsByDefaultAndIncludesWhenEnabled(t *testing.T) {
	h := newHub(config{"SHIELD": "yes"})
	now := time.Now()
	var trHuman, trAll result[traffic]
	trHuman.set(traffic{requests: 4, visits: 1, bytes: 400, botReqs: 20, bots: []count{{label: "Search Engine Crawler", n: 20}}}, nil)
	trAll.set(traffic{requests: 24, visits: 6, pageViews: 9, bytes: 2400, botReqs: 20, bots: []count{{label: "Search Engine Crawler", n: 20}}}, nil)
	h.s.traffic[trafficKey{window: "24h", bots: false}] = trHuman
	h.s.traffic[trafficKey{window: "24h", bots: true}] = trAll
	var vr result[visits]
	vr.set(visits{
		requests: 24, totalVisitors: 2,
		visitors: []visitor{
			{ip: "66.249.66.1", country: "US", agent: "Mozilla/5.0 (compatible; Googlebot/2.1)", last: now, requests: 20, bot: true},
			{ip: "198.51.100.1", country: "US", agent: "Mozilla/5.0 Chrome/135.0.0.0", last: now.Add(-time.Minute), requests: 4},
		},
		humanReqs: 4, humanTotal: 1,
		humans: []visitor{
			{ip: "198.51.100.1", country: "US", agent: "Mozilla/5.0 Chrome/135.0.0.0", last: now.Add(-time.Minute), requests: 4},
		},
		lastLogged: now,
	}, nil)
	h.s.visits["24h"] = vr

	def := h.viewFor("allowed", "24h", false)
	if !def.Meta.ShieldEnabled || def.Allowed == nil {
		t.Fatalf("missing shield or allowed dto: %+v", def)
	}
	if len(def.Allowed.Visits.Items) != 1 || def.Allowed.Visits.Items[0].IP != "198.51.100.1" || def.Allowed.Visits.HiddenBots != 1 {
		t.Fatalf("default allowed visits leaked bots or missed human: %+v", def.Allowed.Visits)
	}
	if def.Allowed.Traffic.Requests != 4 {
		t.Fatalf("default allowed traffic = %+v", def.Allowed.Traffic)
	}

	withBots := h.viewFor("allowed", "24h", true)
	if len(withBots.Allowed.Visits.Items) != 2 || withBots.Allowed.Traffic.PageViews != 9 {
		t.Fatalf("bots-enabled allowed view missed bots: %+v", withBots.Allowed)
	}
}
