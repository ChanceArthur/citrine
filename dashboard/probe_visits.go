package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type visitor struct {
	ip       string
	country  string
	agent    string
	referer  string
	first    time.Time
	last     time.Time
	requests int
	status   int
	paths    []string
	cf       map[string]string
	bot      bool
}

type visits struct {
	requests      int
	totalVisitors int
	visitors      []visitor
	humanReqs     int
	humanTotal    int
	humans        []visitor
	lastLogged    time.Time
}

var botTokens = []string{
	"bot", "crawl", "spider", "headless", "scan",
	"google-inspectiontool", "google-site-verification", "googleother", "mediapartners-google",
	"facebookexternalhit", "externalagent", "externalfetcher", "whatsapp/", "bingpreview",
	"slurp", "feedfetcher", "lighthouse", "pagespeed", "uptime", "pingdom", "statuscake", "datadog",
	"curl/", "wget/", "python-", "go-http-client", "scrapy", "libwww", "axios/", "node-fetch", "undici", "aiohttp", "okhttp",
}

func isBot(ua string) bool {
	s := strings.ToLower(strings.TrimSpace(ua))
	if s == "" {
		return true
	}
	for _, tok := range botTokens {
		if strings.Contains(s, tok) {
			return true
		}
	}
	return false
}

func readVisits(window time.Duration) (visits, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	since := time.Now().Add(-window)
	cmd := command(ctx, sysBin("journalctl"), "--user", "--unit=citrine-visits.service", "--no-pager", "-o", "cat",
		"--since", "@"+strconv.FormatInt(since.Unix(), 10))
	out, err := cmd.StdoutPipe()
	if err != nil {
		return visits{}, err
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return visits{}, explain(cmd.Args, err, "", ctx.Err())
	}
	v := parseVisits(out)
	_, _ = io.Copy(io.Discard, out)
	if err := cmd.Wait(); err != nil && (v.requests == 0 || ctx.Err() != nil) {
		return v, explain(cmd.Args, err, stderr.String(), ctx.Err())
	}
	return v, nil
}

func parseVisits(r io.Reader) visits {
	var v visits
	by := map[string]*visitor{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		var e struct {
			Msg       string            `json:"msg"`
			Time      time.Time         `json:"time"`
			Status    int               `json:"status"`
			Path      string            `json:"path"`
			UserAgent string            `json:"userAgent"`
			Referer   string            `json:"referer"`
			CF        map[string]string `json:"cf"`
		}
		if json.Unmarshal(line, &e) != nil || e.Msg != "visit" {
			continue
		}
		e.Path, e.UserAgent, e.Referer = clean(e.Path), clean(e.UserAgent), clean(e.Referer)
		for name, value := range e.CF {
			e.CF[name] = clean(value)
		}
		v.requests++
		if e.Time.After(v.lastLogged) {
			v.lastLogged = e.Time
		}
		ip := e.CF["cf-connecting-ip"]
		vis := by[ip]
		if vis == nil {
			vis = &visitor{ip: ip, first: e.Time}
			by[ip] = vis
		}
		vis.requests++
		if !e.Time.IsZero() && (vis.first.IsZero() || e.Time.Before(vis.first)) {
			vis.first = e.Time
		}
		if vis.last.IsZero() || !e.Time.Before(vis.last) {
			vis.last, vis.status, vis.cf = e.Time, e.Status, e.CF
			vis.country, vis.agent, vis.referer = e.CF["cf-ipcountry"], e.UserAgent, e.Referer
		}
		vis.paths = append(slices.DeleteFunc(vis.paths, func(p string) bool { return p == e.Path }), e.Path)
		if len(vis.paths) > 8 {
			vis.paths = vis.paths[1:]
		}
	}
	v.totalVisitors = len(by)
	for _, vis := range by {
		vis.bot = isBot(vis.agent)
		v.visitors = append(v.visitors, *vis)
		if !vis.bot {
			v.humanTotal++
			v.humanReqs += vis.requests
			v.humans = append(v.humans, *vis)
		}
	}
	sort.Slice(v.visitors, func(i, j int) bool { return v.visitors[i].last.After(v.visitors[j].last) })
	if len(v.visitors) > 200 {
		v.visitors = v.visitors[:200]
	}
	sort.Slice(v.humans, func(i, j int) bool { return v.humans[i].last.After(v.humans[j].last) })
	if len(v.humans) > 200 {
		v.humans = v.humans[:200]
	}
	return v
}
