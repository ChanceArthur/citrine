package main

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"charm.land/bubbles/v2/key"
	tea "charm.land/bubbletea/v2"
)

var kBots = bind("b", "show bots", "b")

type allowedTab struct {
	sel, off int
	bots     bool
}

func (allowedTab) title() string { return "Allowed" }

func (al *allowedTab) needs() []kind {
	if al.bots {
		return []kind{kTrafficAll, kVisits}
	}
	return []kind{kTraffic, kVisits}
}

func (al *allowedTab) keys(*app) []key.Binding {
	bots := kBots
	if al.bots {
		bots = bind("b", "hide bots", "b")
	}
	return []key.Binding{kWindow, bots}
}

func (al *allowedTab) trafficResult(a *app) result[traffic] {
	if al.bots {
		return a.s.trafficAll
	}
	return a.s.traffic
}

func (al *allowedTab) shown(a *app) []visitor {
	if al.bots {
		return a.s.visits.val.visitors
	}
	return a.s.visits.val.humans
}

func (al *allowedTab) selects(a *app, msg tea.KeyPressMsg) bool {
	n := len(al.shown(a))
	return (key.Matches(msg, kUp) && al.sel > 0) || (key.Matches(msg, kDown) && al.sel < n-1)
}

func (al *allowedTab) key(a *app, msg tea.KeyPressMsg) tea.Cmd {
	n := len(al.shown(a))
	switch {
	case key.Matches(msg, kWindow):
		al.sel, al.off = 0, 0
		return a.cycleWindow()
	case key.Matches(msg, kBots):
		al.bots = !al.bots
		al.sel, al.off = 0, 0
		return tea.Batch(a.schedule(false), a.spinUp())
	case key.Matches(msg, kUp):
		al.sel = clamp(al.sel-1, 0, n-1)
	case key.Matches(msg, kDown):
		al.sel = clamp(al.sel+1, 0, n-1)
	}
	return nil
}

func (al *allowedTab) view(a *app, w, h int) string {
	t := a.t
	hint := "who Cloudflare let through · w cycles · b shows bots"
	if al.bots {
		hint = "who Cloudflare let through · w cycles · b hides bots"
	}
	head := spread(a.windowPicker(), t.dim(hint), w)
	out := []string{head, "", al.traffic(a, w), al.visitors(a, w, h)}
	if r := al.trafficResult(a); r.ok {
		cs := []chart{
			{"Countries", r.val.countries, t.c.accent},
			{"Paths", r.val.paths, t.c.accent},
			{"Status codes", r.val.statuses, t.c.info},
			{"Cache", r.val.cache, t.c.info},
		}
		if al.bots {
			cs = append(cs, chart{"Verified bots", r.val.bots, t.c.warn})
		}
		out = append(out, a.charts(cs, w)...)
	}
	return strings.Join(out, "\n")
}

func (al *allowedTab) traffic(a *app, w int) string {
	t := a.t
	r := al.trafficResult(a)
	switch {
	case !r.ok && r.err != nil:
		return t.tint(lvBad, "Can't read Cloudflare's analytics: ") + t.muted(errText(r.err))
	case !r.ok:
		return t.dim(a.spin.View() + " asking Cloudflare about the last " + windows[a.visitIdx].name)
	}
	v := r.val
	reqTotal := v.totalReqs
	if reqTotal <= 0 {
		reqTotal = v.requests
	}
	summary := t.text(plural(v.requests, "request", "requests")) + t.dim(" · ") + t.text(plural(v.visits, "visit", "visits"))
	if al.bots {
		summary += t.dim(" · ") + t.text(plural(v.pageViews, "page view", "page views"))
	}
	lines := []string{
		summary,
		t.muted(size(v.bytes) + " served · cache answered " + pct(min(1, share(float64(v.cachedReqs), float64(reqTotal)))) + " of requests, " + pct(min(1, share(float64(v.cachedBytes), float64(v.bytes)))) + " of bytes"),
		t.muted(fmt.Sprintf("4xx %.1f%% · 5xx %.1f%%", v.status4xx*100, v.status5xx*100)),
	}
	if v.originP50 > 0 {
		lines[2] += t.muted(fmt.Sprintf(" · origin p50 %.0f ms, p95 %.0f ms", v.originP50, v.originP95))
	}
	lines = append(lines, a.trafficSpark(v.hist, w-4, t.c.accent)...)
	title := t.bold("Traffic") + t.dim(" · bots hidden")
	if al.bots {
		title = t.bold("Traffic") + t.dim(" · including bots")
	} else if v.botReqs > 0 {
		title = t.bold("Traffic") + t.dim(" · hiding "+plural(v.botReqs, "bot request", "bot requests"))
	}
	return t.box(title, lines, w, 0)
}

func clipped(lines []string, w int) []string {
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = clip(l, w)
	}
	return out
}

func missedSince(tr traffic, v visits) (time.Time, bool) {
	logged := v.lastLogged
	for _, vis := range v.visitors {
		if vis.last.After(logged) {
			logged = vis.last
		}
	}
	return tr.lastServed, !tr.lastServed.IsZero() && tr.lastServed.Sub(logged) > 10*time.Minute
}

func (al *allowedTab) visitors(a *app, w, h int) string {
	t := a.t
	r := a.s.visits
	title := t.bold("Visitors") + t.dim(" · what reached the site")
	switch {
	case !r.ok && r.err != nil:
		return t.box(title, []string{t.tint(lvBad, "Can't read the visit log: ") + t.muted(errText(r.err))}, w, 0)
	case !r.ok:
		return t.box(title, []string{t.dim(a.spin.View() + " reading the visit log for the last " + windows[a.visitIdx].name)}, w, 0)
	}
	var gap []string
	tr := al.trafficResult(a)
	if !tr.ok {
		tr = a.s.traffic
	}
	if tr.ok {
		if at, missed := missedSince(tr.val, r.val); missed {
			gap = []string{t.tint(lvWarn, "Cloudflare served requests at "+stamp(at)+" the visit log doesn't have"),
				t.muted("citrine-visits' tail may be down, or the shield isn't deployed"), ""}
		}
	}
	vs := al.shown(a)
	hiddenBots := max(0, r.val.totalVisitors-r.val.humanTotal)
	if len(vs) == 0 {
		msg := "nobody yet"
		if !al.bots && hiddenBots > 0 {
			title += t.dim(" · " + plural(hiddenBots, "bot", "bots") + " hidden")
			msg = "only bots so far — b shows " + plural(hiddenBots, "bot", "bots")
		}
		return t.box(title, append(clipped(gap, w-4), t.dim(msg)), w, 0)
	}
	al.sel = clamp(al.sel, 0, len(vs)-1)
	reqs, addrs := r.val.humanReqs, max(len(vs), r.val.humanTotal)
	if al.bots {
		reqs, addrs = r.val.requests, max(len(vs), r.val.totalVisitors)
	}
	title = t.bold("Visitors") + t.dim(" · "+plural(reqs, "request", "requests")+" from "+plural(addrs, "address", "addresses"))
	if hiddenBots > 0 {
		if al.bots {
			title += t.dim(" · including " + plural(hiddenBots, "bot", "bots"))
		} else {
			title += t.dim(" · " + plural(hiddenBots, "bot", "bots") + " hidden")
		}
	}
	cols := []col{{title: "seen", w: 9}, {title: "from", w: 4}, {title: "address", w: 22}, {title: "reqs", w: 5, right: true}, {title: "agent", w: 0}}
	var rows [][]string
	for _, v := range vs {
		rows = append(rows, []string{t.muted(ago(v.last)), t.muted(v.country), t.soft(v.ip), t.text(commas(v.requests)), t.dim(agentName(v.agent))})
	}
	lw, dw := w, w
	if w >= 110 {
		lw = (w - 2) * 3 / 5
		dw = w - lw - 2
	}
	list := t.table(cols, rows, al.sel, lw-4, clamp(h/2, 8, 20), &al.off)
	list = append(clipped(gap, lw-4), list...)
	return a.listWithDetail(title, list, t.bold(vs[al.sel].ip), al.detail(t, vs[al.sel], dw-4), w)
}

func (allowedTab) detail(t theme, v visitor, w int) []string {
	lines := []string{
		field(t, "first seen", stamp(v.first), w),
		field(t, "last seen", stamp(v.last)+" · "+ago(v.last), w),
		field(t, "requests", commas(v.requests)+" · last answered "+fmt.Sprint(v.status), w),
	}
	lines = append(lines, wrappedField(t, "user-agent", v.agent, w)...)
	if v.referer != "" {
		lines = append(lines, wrappedField(t, "referer", v.referer, w)...)
	}
	names := make([]string, 0, len(v.cf))
	for name := range v.cf {
		names = append(names, name)
	}
	sort.Strings(names)
	lines = append(lines, "", t.heading("cf headers"))
	for _, name := range names {
		lines = append(lines, field(t, name, v.cf[name], w))
	}
	lines = append(lines, "", t.heading("latest paths"))
	paths := slices.Clone(v.paths)
	slices.Reverse(paths)
	for _, p := range paths {
		lines = append(lines, t.soft(p))
	}
	return lines
}

func agentName(ua string) string {
	if _, rest, ok := strings.Cut(ua, "compatible; "); ok {
		name, _, _ := strings.Cut(rest, ";")
		name, _, _ = strings.Cut(name, ")")
		return name
	}
	if ua == "" {
		return "(none)"
	}
	return ua
}
