package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

type kind int

const (
	kSys kind = iota
	kContainers
	kStats
	kImages
	kPending
	kUnits
	kUserUnits
	kFailed
	kOstree
	kVersions
	kTailnet
	kServe
	kPool
	kScrub
	kDisks
	kSmart
	kSnapshots
	kDrive
	kTraffic
	kStops
	kVisits
	kIfaces
	kAlerts
	kSudo
	kZone
	kinds
)

var every = [kinds]time.Duration{
	kSys:        2 * time.Second,
	kContainers: 5 * time.Second,
	kStats:      10 * time.Second,
	kImages:     time.Minute,
	kPending:    30 * time.Minute,
	kUnits:      10 * time.Second,
	kUserUnits:  5 * time.Second,
	kFailed:     30 * time.Second,
	kOstree:     30 * time.Second,
	kTailnet:    15 * time.Second,
	kServe:      2 * time.Minute,
	kPool:       15 * time.Second,
	kScrub:      30 * time.Second,
	kDisks:      time.Minute,
	kSmart:      15 * time.Minute,
	kSnapshots:  15 * time.Minute,
	kDrive:      30 * time.Second,
	kTraffic:    2 * time.Minute,
	kStops:      2 * time.Minute,
	kVisits:     time.Minute,
	kIfaces:     3 * time.Second,
	kAlerts:     time.Minute,
	kZone:       time.Minute,
}

var systemExtras = []string{
	"rpm-ostreed-automatic.timer", "rpm-ostreed-automatic.service",
	"tailscaled.service", "smb.service", "sshd.service",
}

var userExtras = []string{
	"podman-auto-update.timer", "podman-auto-update.service",
	"citrine-data.service", "citrine-dashboard.service", "citrine-visits.service",
}

type result[T any] struct {
	val T
	err error
	ok  bool
	at  time.Time
}

func (r *result[T]) set(v T, err error) {
	r.err = err
	r.at = time.Now()
	if err == nil {
		r.val, r.ok = v, true
	}
}

type sched struct {
	at   time.Time
	busy bool
	gen  int
}

type podState struct {
	quadlets []quadlet
	ps       map[string]psEntry
	apps     map[string]installedApp
}

type unitSet struct {
	units map[string]unit
	names []string
}

type sudoState int

const (
	sudoUnknown sudoState = iota
	sudoFree
	sudoAsks
	sudoLocked
	sudoAbsent
)

type trafficKey struct {
	window string
	bots   bool
}

type store struct {
	prev      sysReading
	sys       sysReading
	cpu       float64
	mem       float64
	rx, tx    float64
	cpuHist   []float64
	netHist   []float64
	pods      result[podState]
	stats     result[map[string]ctrStats]
	images    result[map[string]imageInfo]
	pending   result[map[string]string]
	units     result[unitSet]
	userUnits result[unitSet]
	failed    result[[]failedUnit]
	ostree    result[ostreeStatus]
	versions  result[[]string]
	tailnet   result[tailnet]
	serve     result[[]route]
	pool      result[pool]
	scrub     result[scrub]
	disks     result[[]disk]
	smart     result[map[string]smart]
	snapshots result[[]snapshot]
	drive     result[drive]
	traffic   map[trafficKey]result[traffic]
	stops     map[string]result[[]shieldEvent]
	visits    map[string]result[visits]
	ifaces    result[[]iface]
	alerts    result[[]entry]
	zone      result[string]
	ifPrev    map[string]ifCounters
	ifAt      time.Time
	ifHist    map[string][]float64
	sudo      sudoState
}

type sseMsg struct {
	event string
	data  []byte
}

type subscriber struct {
	id     int
	tab    string
	window string
	bots   bool
	ch     chan sseMsg
}

type hub struct {
	mu             sync.RWMutex
	ctx            context.Context
	cfg            config
	cfgStamp       string
	host           string
	kernel         string
	rel            release
	s              store
	meta           [kinds]sched
	cfBusy         map[string]bool
	cfAt           map[string]time.Time
	tasks          []*task
	nextTaskID     int
	subs           map[int]*subscriber
	nextSubID      int
	wake           chan struct{}
	disablePoll    bool
	onConfigReload func()
}

func (h *hub) sudoState() sudoState {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.s.sudo
}

func newHub(cfg config) *hub {
	host, _ := os.Hostname()
	initialSudo := sudoUnknown
	if os.Geteuid() == 0 {
		initialSudo = sudoFree
	}
	return &hub{
		ctx:      context.Background(),
		cfg:      cfg,
		cfgStamp: configStamp(),
		host:     host,
		kernel:   kernel(),
		rel:      readRelease(releasePath),
		s: store{
			traffic: map[trafficKey]result[traffic]{},
			stops:   map[string]result[[]shieldEvent]{},
			visits:  map[string]result[visits]{},
			ifHist:  map[string][]float64{},
			sudo:    initialSudo,
		},
		cfBusy: map[string]bool{},
		cfAt:   map[string]time.Time{},
		subs:   map[int]*subscriber{},
		wake:   make(chan struct{}, 1),
	}
}

func validWindow(w string) (string, time.Duration) {
	switch w {
	case "1h":
		return "1h", time.Hour
	case "7d":
		return "7d", 7 * 24 * time.Hour
	case "30d":
		return "30d", 30 * 24 * time.Hour
	default:
		return "24h", 24 * time.Hour
	}
}

func tabNeeds(tab string) []kind {
	switch tab {
	case "containers":
		return []kind{kContainers, kUserUnits, kStats, kImages, kPending}
	case "services":
		return []kind{kUnits, kUserUnits, kFailed, kContainers}
	case "storage":
		return []kind{kPool, kScrub, kDisks, kSmart, kUnits}
	case "backups":
		return []kind{kUnits, kSnapshots, kDrive, kDisks}
	case "system":
		return []kind{kOstree, kUnits}
	case "network":
		return []kind{kTailnet, kServe, kIfaces, kContainers}
	case "allowed":
		return []kind{kTraffic, kVisits}
	case "blocked":
		return []kind{kTraffic, kStops}
	case "logs":
		return []kind{kUnits, kContainers}
	default:
		return []kind{kSys, kContainers, kUserUnits, kUnits, kFailed, kOstree, kTailnet, kPool, kDrive, kAlerts, kTraffic}
	}
}

func (h *hub) run(ctx context.Context) {
	h.mu.Lock()
	h.ctx = ctx
	h.mu.Unlock()

	h.startProbe(kSudo)
	tick := time.NewTicker(time.Second)
	cfgTick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	defer cfgTick.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-cfgTick.C:
			h.checkConfigReload()
		case <-tick.C:
			h.schedule(false)
		case <-h.wake:
			h.schedule(false)
		}
	}
}

func (h *hub) signal() {
	select {
	case h.wake <- struct{}{}:
	default:
	}
}

func (h *hub) checkConfigReload() {
	stamp := configStamp()
	h.mu.Lock()
	if stamp == h.cfgStamp || stamp == "" {
		h.mu.Unlock()
		return
	}
	h.cfgStamp = stamp
	h.mu.Unlock()
	h.reloadConfig()
}

func (h *hub) reloadConfig() {
	cfg := loadConfig()
	if len(cfg) == 0 {
		return
	}
	h.mu.Lock()
	h.cfg = cfg
	h.cfgStamp = configStamp()
	h.s.zone = result[string]{}
	h.s.traffic = map[trafficKey]result[traffic]{}
	h.s.stops = map[string]result[[]shieldEvent]{}
	h.s.visits = map[string]result[visits]{}
	h.cfAt = map[string]time.Time{}
	h.meta[kZone].at = time.Time{}
	cb := h.onConfigReload
	h.mu.Unlock()
	if cb != nil {
		cb()
	}
	h.broadcastState()
	h.signal()
}

func (h *hub) subscribe(tab, window string, bots bool) (*subscriber, func()) {
	win, _ := validWindow(window)
	h.mu.Lock()
	h.nextSubID++
	sub := &subscriber{
		id:     h.nextSubID,
		tab:    tab,
		window: win,
		bots:   bots,
		ch:     make(chan sseMsg, 64),
	}
	h.subs[sub.id] = sub
	h.mu.Unlock()

	h.signal()

	unsub := func() {
		h.mu.Lock()
		delete(h.subs, sub.id)
		h.mu.Unlock()
	}
	return sub, unsub
}

func (h *hub) broadcast(event string, payload any) {
	b, err := json.Marshal(payload)
	if err != nil {
		return
	}
	msg := sseMsg{event: event, data: b}
	h.mu.RLock()
	for _, sub := range h.subs {
		select {
		case sub.ch <- msg:
		default:
		}
	}
	h.mu.RUnlock()
}

func (h *hub) broadcastState() {
	h.mu.RLock()
	subs := make([]*subscriber, 0, len(h.subs))
	for _, s := range h.subs {
		subs = append(subs, s)
	}
	h.mu.RUnlock()

	type viewKey struct {
		tab, window string
		bots        bool
	}
	cache := make(map[viewKey][]byte, len(subs))
	for _, sub := range subs {
		k := viewKey{tab: sub.tab, window: sub.window, bots: sub.bots}
		b, ok := cache[k]
		if !ok {
			var err error
			b, err = json.Marshal(h.viewFor(sub.tab, sub.window, sub.bots))
			if err != nil {
				continue
			}
			cache[k] = b
		}
		select {
		case sub.ch <- sseMsg{event: "state", data: b}:
		default:
		}
	}
}

func (h *hub) scrubbingLocked() bool {
	return h.unitLocked("citrine-scrub.service").active == "activating"
}

func (h *hub) schedule(force bool) {
	h.mu.Lock()
	if h.disablePoll || len(h.subs) == 0 {
		h.mu.Unlock()
		return
	}

	seen := map[kind]bool{kSys: true, kZone: true, kContainers: true, kFailed: true}
	wanted := []kind{kSys, kZone, kContainers, kFailed}
	for _, initKind := range []struct {
		k     kind
		ready bool
	}{
		{kUnits, h.s.units.ok || h.s.units.err != nil},
		{kUserUnits, h.s.userUnits.ok || h.s.userUnits.err != nil},
		{kPool, h.s.pool.ok || h.s.pool.err != nil},
		{kOstree, h.s.ostree.ok || h.s.ostree.err != nil},
		{kTailnet, h.s.tailnet.ok || h.s.tailnet.err != nil},
	} {
		if !initKind.ready && !seen[initKind.k] {
			seen[initKind.k] = true
			wanted = append(wanted, initKind.k)
		}
	}
	if h.scrubbingLocked() && !seen[kScrub] {
		seen[kScrub] = true
		wanted = append(wanted, kScrub)
	}

	trafficNeeds := map[trafficKey]bool{}
	stopsNeeds := map[string]bool{}
	visitsNeeds := map[string]bool{}
	shieldOn := h.cfg["SHIELD"] == "yes"

	for _, sub := range h.subs {
		for _, k := range tabNeeds(sub.tab) {
			switch k {
			case kTraffic:
				if sub.tab == "allowed" {
					trafficNeeds[trafficKey{window: sub.window, bots: sub.bots}] = true
				} else {
					trafficNeeds[trafficKey{window: sub.window, bots: false}] = true
				}
			case kStops:
				stopsNeeds[sub.window] = true
			case kVisits:
				if shieldOn {
					visitsNeeds[sub.window] = true
				}
			default:
				if !seen[k] {
					seen[k] = true
					wanted = append(wanted, k)
				}
			}
		}
	}

	var toStart []kind
	for _, k := range wanted {
		m := &h.meta[k]
		if m.busy {
			continue
		}
		if k == kZone && (h.s.zone.ok || h.cfg["CF_API_TOKEN"] == "" || h.cfg["CF_ZONE_ID"] == "") {
			continue
		}
		interval := every[k]
		if k == kScrub && h.scrubbingLocked() {
			interval = 5 * time.Second
		}
		if !force && !m.at.IsZero() && (interval == 0 || time.Since(m.at) < interval) {
			continue
		}
		toStart = append(toStart, k)
	}

	var toTraffic []trafficKey
	for tk := range trafficNeeds {
		ck := fmt.Sprintf("traffic:%s:%v", tk.window, tk.bots)
		if h.cfBusy[ck] {
			continue
		}
		if !force && !h.cfAt[ck].IsZero() && time.Since(h.cfAt[ck]) < every[kTraffic] {
			continue
		}
		h.cfBusy[ck] = true
		toTraffic = append(toTraffic, tk)
	}

	var toStops []string
	for win := range stopsNeeds {
		ck := "stops:" + win
		if h.cfBusy[ck] {
			continue
		}
		if !force && !h.cfAt[ck].IsZero() && time.Since(h.cfAt[ck]) < every[kStops] {
			continue
		}
		h.cfBusy[ck] = true
		toStops = append(toStops, win)
	}

	var toVisits []string
	for win := range visitsNeeds {
		ck := "visits:" + win
		if h.cfBusy[ck] {
			continue
		}
		if !force && !h.cfAt[ck].IsZero() && time.Since(h.cfAt[ck]) < every[kVisits] {
			continue
		}
		h.cfBusy[ck] = true
		toVisits = append(toVisits, win)
	}
	h.mu.Unlock()

	for _, k := range toStart {
		h.startProbe(k)
	}
	for _, tk := range toTraffic {
		go h.loadTraffic(tk)
	}
	for _, win := range toStops {
		go h.loadStops(win)
	}
	for _, win := range toVisits {
		go h.loadVisits(win)
	}
}

func (h *hub) refresh(tab, window string, bots bool) {
	win, _ := validWindow(window)
	h.mu.Lock()
	if h.disablePoll {
		h.mu.Unlock()
		return
	}
	var toStart []kind
	seen := map[kind]bool{kSys: true, kZone: true}
	for _, k := range append([]kind{kSys, kZone}, tabNeeds(tab)...) {
		switch k {
		case kTraffic:
			tk := trafficKey{window: win, bots: tab == "allowed" && bots}
			ck := fmt.Sprintf("traffic:%s:%v", tk.window, tk.bots)
			if !h.cfBusy[ck] {
				h.cfBusy[ck] = true
				go h.loadTraffic(tk)
			}
		case kStops:
			ck := "stops:" + win
			if !h.cfBusy[ck] {
				h.cfBusy[ck] = true
				go h.loadStops(win)
			}
		case kVisits:
			if h.cfg["SHIELD"] == "yes" {
				ck := "visits:" + win
				if !h.cfBusy[ck] {
					h.cfBusy[ck] = true
					go h.loadVisits(win)
				}
			}
		default:
			if seen[k] && k != kSys && k != kZone {
				continue
			}
			seen[k] = true
			if k == kZone && (h.cfg["CF_API_TOKEN"] == "" || h.cfg["CF_ZONE_ID"] == "") {
				continue
			}
			if !h.meta[k].busy {
				toStart = append(toStart, k)
			}
		}
	}
	h.mu.Unlock()
	for _, k := range toStart {
		h.startProbe(k)
	}
}

func (h *hub) reloadKinds(ks ...kind) {
	h.mu.Lock()
	if h.disablePoll {
		h.mu.Unlock()
		return
	}
	var toStart []kind
	for _, k := range ks {
		switch k {
		case kTraffic:
			for tk := range h.s.traffic {
				ck := fmt.Sprintf("traffic:%s:%v", tk.window, tk.bots)
				if !h.cfBusy[ck] {
					h.cfBusy[ck] = true
					go h.loadTraffic(tk)
				}
			}
		case kStops:
			for win := range h.s.stops {
				ck := "stops:" + win
				if !h.cfBusy[ck] {
					h.cfBusy[ck] = true
					go h.loadStops(win)
				}
			}
		case kVisits:
			if h.cfg["SHIELD"] == "yes" {
				for win := range h.s.visits {
					ck := "visits:" + win
					if !h.cfBusy[ck] {
						h.cfBusy[ck] = true
						go h.loadVisits(win)
					}
				}
			}
		default:
			if !h.meta[k].busy {
				toStart = append(toStart, k)
			}
		}
	}
	h.mu.Unlock()
	for _, k := range toStart {
		h.startProbe(k)
	}
}

func (h *hub) loadTraffic(tk trafficKey) {
	h.mu.RLock()
	token, zone := h.cfg["CF_API_TOKEN"], h.cfg["CF_ZONE_ID"]
	h.mu.RUnlock()
	_, d := validWindow(tk.window)
	v, err := readTraffic(token, zone, d, 48, tk.bots)
	ck := fmt.Sprintf("traffic:%s:%v", tk.window, tk.bots)
	h.mu.Lock()
	r := h.s.traffic[tk]
	r.set(v, err)
	h.s.traffic[tk] = r
	h.cfBusy[ck] = false
	h.cfAt[ck] = time.Now()
	h.mu.Unlock()
	h.broadcastState()
}

func (h *hub) loadStops(win string) {
	h.mu.RLock()
	token, zone, withShield := h.cfg["CF_API_TOKEN"], h.cfg["CF_ZONE_ID"], h.cfg["SHIELD"] == "yes"
	h.mu.RUnlock()
	_, d := validWindow(win)
	v, err := readStops(token, zone, d, withShield)
	ck := "stops:" + win
	h.mu.Lock()
	r := h.s.stops[win]
	r.set(v, err)
	h.s.stops[win] = r
	h.cfBusy[ck] = false
	h.cfAt[ck] = time.Now()
	h.mu.Unlock()
	h.broadcastState()
}

func (h *hub) loadVisits(win string) {
	_, d := validWindow(win)
	v, err := readVisits(d)
	ck := "visits:" + win
	h.mu.Lock()
	r := h.s.visits[win]
	r.set(v, err)
	h.s.visits[win] = r
	h.cfBusy[ck] = false
	h.cfAt[ck] = time.Now()
	h.mu.Unlock()
	h.broadcastState()
}

func (h *hub) startProbe(k kind) {
	h.mu.Lock()
	if h.disablePoll || h.meta[k].busy {
		h.mu.Unlock()
		return
	}
	h.meta[k].gen++
	gen := h.meta[k].gen
	h.meta[k].busy = true
	cfg := h.cfg
	var knownDisks []disk
	if k == kSmart && h.s.disks.ok {
		knownDisks = slices.Clone(h.s.disks.val)
	}
	var userUnitNames []string
	if k == kUserUnits {
		userUnitNames = append([]string{}, userExtras...)
		for _, q := range h.s.pods.val.quadlets {
			userUnitNames = append(userUnitNames, q.unit)
		}
	}
	h.mu.Unlock()

	go func() {
		var apply func()
		var needUserUnits bool
		switch k {
		case kSys:
			v, err := readSystem()
			apply = func() {
				if err == nil {
					h.applySysLocked(v)
				}
			}
		case kContainers:
			dir, appsDir := cfg.quadlets(), cfg.apps()
			qs, err := readQuadlets(dir)
			var ps map[string]psEntry
			var apps map[string]installedApp
			if err == nil {
				ps, err = podmanPS()
				apps = readApps(appsDir)
			}
			apply = func() {
				h.s.pods.set(podState{quadlets: qs, ps: ps, apps: apps}, err)
				if err == nil {
					for _, q := range qs {
						if _, ok := h.s.userUnits.val.units[q.unit]; !ok {
							needUserUnits = true
							break
						}
					}
				}
			}
		case kStats:
			v, err := podmanStats()
			apply = func() { h.s.stats.set(v, err) }
		case kImages:
			v, err := podmanImages()
			apply = func() { h.s.images.set(v, err) }
		case kPending:
			v, err := readPending(cfg.quadlets())
			apply = func() { h.s.pending.set(v, err) }
		case kUnits:
			names, err := listUnitFiles(false, "citrine-*")
			var us unitSet
			if err == nil {
				names = append(names, systemExtras...)
				var units map[string]unit
				units, err = showUnits(false, names)
				us = unitSet{units: units, names: names}
			}
			apply = func() { h.s.units.set(us, err) }
		case kUserUnits:
			units, err := showUnits(true, userUnitNames)
			apply = func() { h.s.userUnits.set(unitSet{units: units, names: userUnitNames}, err) }
		case kFailed:
			sys, err := listFailed(false)
			if err == nil {
				usr, _ := listFailed(true)
				sys = append(sys, usr...)
			}
			apply = func() { h.s.failed.set(sys, err) }
		case kOstree:
			v, err := rpmOstreeStatus()
			apply = func() { h.s.ostree.set(v, err) }
		case kVersions:
			v, err := listVersions(cfg.repo())
			apply = func() { h.s.versions.set(v, err) }
		case kTailnet:
			v, err := tailscaleStatus()
			apply = func() { h.s.tailnet.set(v, err) }
		case kServe:
			v, err := tailscaleServe()
			apply = func() { h.s.serve.set(v, err) }
		case kPool:
			v, err := readPool(cfg["POOL_LABEL"], cfg["POOL_MOUNT"])
			apply = func() { h.s.pool.set(v, err) }
		case kScrub:
			v, err := readScrub()
			apply = func() { h.s.scrub.set(v, err) }
		case kDisks:
			v, err := readDisks(cfg["POOL_LABEL"], cfg["BACKUP_LABEL"])
			apply = func() { h.s.disks.set(v, err) }
		case kSmart:
			disks := knownDisks
			var err error
			if len(disks) == 0 {
				disks, err = readDisks(cfg["POOL_LABEL"], cfg["BACKUP_LABEL"])
			}
			var v map[string]smart
			if err == nil {
				v = readSmart(disks)
			}
			apply = func() { h.s.smart.set(v, err) }
		case kAlerts:
			es, err := readJournal(query{prio: 3, lines: 2000, since: time.Now().Add(-24 * time.Hour)})
			es = slices.DeleteFunc(es, func(e entry) bool { return e.prio > 3 })
			es = es[max(0, len(es)-6):]
			apply = func() { h.s.alerts.set(es, err) }
		case kSnapshots:
			v, err := r2Snapshots()
			apply = func() { h.s.snapshots.set(v, err) }
		case kDrive:
			v, err := readDrive(cfg["BACKUP_MOUNT"])
			apply = func() { h.s.drive.set(v, err) }
		case kIfaces:
			v, err := readIfaces()
			apply = func() { h.applyIfacesLocked(v, err) }
		case kZone:
			v, err := readZone(cfg["CF_API_TOKEN"], cfg["CF_ZONE_ID"])
			apply = func() { h.s.zone.set(v, err) }
		case kSudo:
			v, _ := probeSudo()
			apply = func() { h.s.sudo = v }
		}

		h.mu.Lock()
		if h.meta[k].gen == gen {
			h.meta[k].busy = false
			h.meta[k].at = time.Now()
			if apply != nil {
				apply()
			}
		}
		h.mu.Unlock()

		if needUserUnits {
			h.startProbe(kUserUnits)
		}
		h.broadcastState()
	}()
}

func probeSudo() (sudoState, error) {
	if os.Geteuid() == 0 {
		return sudoFree, nil
	}
	_, err := run(5*time.Second, sysBin("sudo"), "-k", "-n", "--", sysBin("true"))
	switch {
	case err == nil:
		return sudoFree, nil
	case errors.Is(err, errPassword):
		return sudoAsks, nil
	}
	return sudoAbsent, nil
}

func push(hist []float64, v float64, n int) []float64 {
	hist = append(hist, v)
	if len(hist) > n {
		hist = hist[len(hist)-n:]
	}
	return hist
}

func (h *hub) applySysLocked(v sysReading) {
	s := &h.s
	s.prev, s.sys = s.sys, v
	if !s.prev.at.IsZero() {
		s.cpu = cpuBusy(s.prev.cpu, v.cpu)
		s.cpuHist = push(s.cpuHist, s.cpu, 120)
		dt := v.at.Sub(s.prev.at).Seconds()
		if dt > 0 {
			var rx, tx uint64
			for name, c := range v.net {
				if p, ok := s.prev.net[name]; ok && physical(name) {
					rx += c.rx - min(c.rx, p.rx)
					tx += c.tx - min(c.tx, p.tx)
				}
			}
			s.rx, s.tx = float64(rx)/dt, float64(tx)/dt
			s.netHist = push(s.netHist, s.rx+s.tx, 120)
		}
	}
	if v.memTotal > 0 {
		s.mem = float64(v.memTotal-min(v.memTotal, v.memAvail)) / float64(v.memTotal)
	}
}

func (h *hub) applyIfacesLocked(v []iface, err error) {
	s := &h.s
	if err != nil {
		s.ifaces.set(nil, err)
		return
	}
	counters, _ := readNetDev("/proc/net/dev")
	now := time.Now()
	if s.ifHist == nil {
		s.ifHist = map[string][]float64{}
	}
	dt := now.Sub(s.ifAt).Seconds()
	for i := range v {
		c, ok := counters[v[i].name]
		p, had := s.ifPrev[v[i].name]
		if ok && had && dt > 0 && !s.ifAt.IsZero() {
			v[i].rxRate = float64(c.rx-min(c.rx, p.rx)) / dt
			v[i].txRate = float64(c.tx-min(c.tx, p.tx)) / dt
			s.ifHist[v[i].name] = push(s.ifHist[v[i].name], v[i].rxRate+v[i].txRate, 60)
		}
	}
	s.ifPrev, s.ifAt = counters, now
	s.ifaces.set(v, nil)
}

func (h *hub) startTask(s spec, password []byte, onAuthFail func()) (*task, error) {
	h.mu.Lock()
	for _, t := range h.tasks {
		t.mu.Lock()
		running := t.running
		t.mu.Unlock()
		if running && t.spec.key == s.key {
			h.mu.Unlock()
			return nil, fmt.Errorf("%s is already running", s.title)
		}
	}
	stdin := s.stdin
	s.stdin = ""
	h.nextTaskID++
	t := &task{id: h.nextTaskID, spec: s, started: time.Now(), running: true}
	h.tasks = append(h.tasks, t)
	if len(h.tasks) > 50 {
		h.tasks = h.tasks[len(h.tasks)-50:]
	}
	sudoIsFree := h.s.sudo == sudoFree
	ctx := h.ctx
	h.mu.Unlock()

	h.broadcast("task_started", t.snapshot())
	h.broadcast("toast", toastDTO{Level: "info", Text: s.title + " started"})

	go executeTask(ctx, t, stdin, password, sudoIsFree,
		func(id int, l logLine) {
			h.broadcast("task_line", taskLineDTO{ID: id, Line: l})
		},
		func(id int, err error) {
			if errors.Is(err, errPassword) && onAuthFail != nil {
				onAuthFail()
			}
			snap := t.snapshot()
			h.broadcast("task_ended", snap)
			if err != nil {
				h.broadcast("toast", toastDTO{Level: "bad", Text: s.title + " failed"})
			} else {
				done := s.done
				if done == "" {
					done = s.title + " finished"
				}
				h.broadcast("toast", toastDTO{Level: "ok", Text: done + " · " + span(t.took())})
			}
			if s.key == "secrets" || s.key == "start:citrine-site.service" {
				h.reloadConfig()
			}
			after := append(append([]kind{}, s.after...), kUnits, kUserUnits, kFailed)
			h.reloadKinds(after...)
		},
	)
	return t, nil
}

func (h *hub) containersLocked() []container {
	var out []container
	for _, q := range h.s.pods.val.quadlets {
		c := container{q: q}
		c.ps, c.exists = h.s.pods.val.ps[q.name]
		c.running = c.exists && c.ps.State == "running"
		c.unit = h.s.userUnits.val.units[q.unit]
		c.stats, c.hasStat = h.s.stats.val[q.name]
		if c.exists {
			c.image = h.s.images.val[c.ps.ImageID]
		}
		c.pending = h.s.pending.val[q.name]
		if ia, ok := h.s.pods.val.apps[q.unit]; ok {
			c.app = &ia
		}
		out = append(out, c)
	}
	return out
}

func (h *hub) unitLocked(name string) unit {
	if u, ok := h.s.units.val.units[name]; ok {
		return u
	}
	return h.s.userUnits.val.units[name]
}

func (h *hub) unitForLocked(name string, user bool) unit {
	if user {
		return h.s.userUnits.val.units[name]
	}
	return h.s.units.val.units[name]
}

func (h *hub) siteLocked() string {
	if h.s.zone.ok && h.s.zone.val != "" {
		return h.s.zone.val
	}
	return h.host
}

func (h *hub) containerBuiltLocked(ct container) string {
	name, ok := strings.CutPrefix(ct.q.image, "localhost/")
	if !ok {
		return ""
	}
	name = strings.TrimSuffix(name, ":latest")
	for _, pair := range strings.Fields(h.cfg["BUILD"]) {
		if n, _, _ := strings.Cut(pair, "="); n == name {
			return name
		}
	}
	return ""
}

func (h *hub) containerOursLocked(ct container) bool {
	reg := h.cfg["REGISTRY"]
	appName := strings.TrimSuffix(ct.q.unit, ".service")
	return h.containerBuiltLocked(ct) != "" || (reg != "" && ct.q.image == reg+"/"+appName+":latest")
}

func (h *hub) containerPreviousLocked(ct container) string {
	appName := strings.TrimSuffix(ct.q.unit, ".service")
	if n := h.containerBuiltLocked(ct); n != "" {
		return "localhost/" + n + ":previous"
	}
	return h.cfg["REGISTRY"] + "/" + appName + ":previous"
}

func (h *hub) servedByLocked(target string) string {
	port := target
	if i := strings.LastIndex(target, ":"); i >= 0 {
		port = strings.Trim(target[i+1:], "/")
	}
	if port == dashboardPort {
		return "Citrine dashboard"
	}
	for _, q := range h.s.pods.val.quadlets {
		for _, p := range q.ports {
			parts := strings.Split(p, ":")
			if len(parts) >= 2 && parts[len(parts)-2] == port {
				return q.name
			}
		}
	}
	return ""
}

// --- DTOs ---

type toastDTO struct {
	Level string `json:"level"`
	Text  string `json:"text"`
}

type taskLineDTO struct {
	ID   int     `json:"id"`
	Line logLine `json:"line"`
}

type taskDTO struct {
	ID      int        `json:"id"`
	Key     string     `json:"key"`
	Title   string     `json:"title"`
	Running bool       `json:"running"`
	Started time.Time  `json:"started"`
	Ended   *time.Time `json:"ended,omitempty"`
	TookMs  int64      `json:"tookMs"`
	Error   string     `json:"error,omitempty"`
	Last    string     `json:"last,omitempty"`
	Lines   []logLine  `json:"lines"`
}

type countDTO struct {
	Label string `json:"label"`
	N     int    `json:"n"`
}

type navSummaryContainerDTO struct {
	Name    string `json:"name"`
	Unit    string `json:"unit"`
	Running bool   `json:"running"`
	Level   string `json:"level"`
}

type navSummaryDTO struct {
	ContainersReady   bool                     `json:"containersReady"`
	ContainersTotal   int                      `json:"containersTotal"`
	ContainersRunning int                      `json:"containersRunning"`
	ContainersSick    int                      `json:"containersSick"`
	ContainersPending int                      `json:"containersPending"`
	ContainersLevel   string                   `json:"containersLevel"`
	ContainerList     []navSummaryContainerDTO `json:"containerList,omitempty"`
	FailedReady       bool                     `json:"failedReady"`
	FailedUnits       int                      `json:"failedUnits"`
	PoolReady         bool                     `json:"poolReady"`
	PoolMounted       bool                     `json:"poolMounted"`
	PoolLevel         string                   `json:"poolLevel"`
	PoolFrac          float64                  `json:"poolFrac"`
	ScrubActive       bool                     `json:"scrubActive"`
	BackupRunning     bool                     `json:"backupRunning"`
	BackupLevel       string                   `json:"backupLevel"`
	OSUpdatePending   string                   `json:"osUpdatePending,omitempty"`
	OSStaged          string                   `json:"osStaged,omitempty"`
	OSPinned          bool                     `json:"osPinned"`
	TailnetReady      bool                     `json:"tailnetReady"`
	TailnetLevel      string                   `json:"tailnetLevel"`
	OnlinePeers       int                      `json:"onlinePeers"`
}

type stateDTO struct {
	Meta       metaDTO        `json:"meta"`
	Summary    navSummaryDTO  `json:"summary"`
	Tab        string         `json:"tab"`
	Window     string         `json:"window"`
	Bots       bool           `json:"bots"`
	Overview   *overviewDTO   `json:"overview,omitempty"`
	Containers *containersDTO `json:"containers,omitempty"`
	Services   *servicesDTO   `json:"services,omitempty"`
	Storage    *storageDTO    `json:"storage,omitempty"`
	Backups    *backupsDTO    `json:"backups,omitempty"`
	System     *systemDTO     `json:"system,omitempty"`
	Network    *networkDTO    `json:"network,omitempty"`
	Allowed    *allowedDTO    `json:"allowed,omitempty"`
	Blocked    *blockedDTO    `json:"blocked,omitempty"`
	Tasks      []taskDTO      `json:"tasks"`
}

type metaDTO struct {
	Hostname      string    `json:"hostname"`
	Site          string    `json:"site"`
	Version       string    `json:"version"`
	Commit        string    `json:"commit"`
	Kernel        string    `json:"kernel"`
	Timezone      string    `json:"timezone"`
	UptimeSec     float64   `json:"uptimeSec"`
	ServerTime    time.Time `json:"serverTime"`
	ShieldEnabled bool      `json:"shieldEnabled"`
	AgyInstalled  bool      `json:"agyInstalled"`
	SudoMode      string    `json:"sudoMode"`
	UserMismatch  string    `json:"userMismatch,omitempty"`
	Busy          bool      `json:"busy"`
}

type healthRowDTO struct {
	Label   string `json:"label"`
	Level   string `json:"level"`
	Text    string `json:"text"`
	Loading bool   `json:"loading,omitempty"`
}

type alertDTO struct {
	At     time.Time `json:"at"`
	Source string    `json:"source"`
	Msg    string    `json:"msg"`
}

type timerDTO struct {
	ID   string    `json:"id"`
	Name string    `json:"name"`
	Next time.Time `json:"next"`
}

type overviewDTO struct {
	Health        []healthRowDTO `json:"health"`
	CPU           float64        `json:"cpu"`
	CPUHist       []float64      `json:"cpuHist"`
	Mem           float64        `json:"mem"`
	MemUsed       uint64         `json:"memUsed"`
	MemTotal      uint64         `json:"memTotal"`
	PoolMounted   bool           `json:"poolMounted"`
	PoolOK        bool           `json:"poolOk"`
	PoolLoading   bool           `json:"poolLoading"`
	PoolFrac      float64        `json:"poolFrac"`
	PoolUsed      uint64         `json:"poolUsed"`
	PoolSize      uint64         `json:"poolSize"`
	RxRate        float64        `json:"rxRate"`
	TxRate        float64        `json:"txRate"`
	NetHist       []float64      `json:"netHist"`
	Temp          float64        `json:"temp"`
	TempLevel     string         `json:"tempLevel"`
	Load          [3]float64     `json:"load"`
	Cores         int            `json:"cores"`
	Kernel        string         `json:"kernel"`
	Alerts        []alertDTO     `json:"alerts"`
	AlertsLoading bool           `json:"alertsLoading"`
	AlertsError   string         `json:"alertsError,omitempty"`
	Upcoming      []timerDTO     `json:"upcoming"`
	UnitsLoading  bool           `json:"unitsLoading"`
}

type containerAppDTO struct {
	Name       string   `json:"name"`
	Containers []string `json:"containers"`
	Join       []string `json:"join"`
	Serve      []string `json:"serve"`
}

type containerDTO struct {
	Name         string           `json:"name"`
	Unit         string           `json:"unit"`
	State        string           `json:"state"`
	Level        string           `json:"level"`
	Running      bool             `json:"running"`
	Active       string           `json:"active"`
	SubState     string           `json:"subState"`
	Since        *time.Time       `json:"since,omitempty"`
	Restarts     int              `json:"restarts"`
	UpSec        float64          `json:"upSec"`
	HasStats     bool             `json:"hasStats"`
	CPU          float64          `json:"cpu"`
	Mem          uint64           `json:"mem"`
	Pids         int              `json:"pids"`
	Image        string           `json:"image"`
	ShortImage   string           `json:"shortImage"`
	ImageCreated *time.Time       `json:"imageCreated,omitempty"`
	ImageDigest  string           `json:"imageDigest,omitempty"`
	Pending      string           `json:"pending,omitempty"`
	AutoUpdate   string           `json:"autoUpdate,omitempty"`
	Networks     []string         `json:"networks"`
	Ports        []string         `json:"ports"`
	Description  string           `json:"description,omitempty"`
	Impact       string           `json:"impact,omitempty"`
	ActionKind   string           `json:"actionKind"`
	BuildName    string           `json:"buildName,omitempty"`
	CanRollback  bool             `json:"canRollback"`
	App          *containerAppDTO `json:"app,omitempty"`
}

type containersDTO struct {
	Items       []containerDTO `json:"items"`
	QuadletsDir string         `json:"quadletsDir"`
	Loading     bool           `json:"loading"`
	Checking    bool           `json:"checking"`
	Error       string         `json:"error,omitempty"`
}

type serviceRowDTO struct {
	ID          string     `json:"id"`
	Target      string     `json:"target"`
	Name        string     `json:"name"`
	User        bool       `json:"user"`
	Timer       bool       `json:"timer"`
	Failed      bool       `json:"failed"`
	Level       string     `json:"level"`
	State       string     `json:"state"`
	Next        *time.Time `json:"next,omitempty"`
	LastLevel   string     `json:"lastLevel,omitempty"`
	LastText    string     `json:"lastText,omitempty"`
	RunningNow  bool       `json:"runningNow,omitempty"`
	Since       *time.Time `json:"since,omitempty"`
	Description string     `json:"description,omitempty"`
	WarnStart   string     `json:"warnStart"`
	WarnRestart string     `json:"warnRestart"`
	WarnStop    string     `json:"warnStop"`
}

type servicesDTO struct {
	Scheduled []serviceRowDTO `json:"scheduled"`
	Services  []serviceRowDTO `json:"services"`
	Failed    []serviceRowDTO `json:"failed"`
	Loading   bool            `json:"loading"`
	Error     string          `json:"error,omitempty"`
}

type poolDeviceDTO struct {
	DevID   int    `json:"devid"`
	Path    string `json:"path"`
	Size    uint64 `json:"size"`
	Used    uint64 `json:"used"`
	Missing bool   `json:"missing"`
	Errors  uint64 `json:"errors"`
}

type allocDTO struct {
	Kind    string `json:"kind"`
	Profile string `json:"profile"`
}

type scrubDTO struct {
	Active   bool       `json:"active"`
	Status   string     `json:"status"`
	Started  *time.Time `json:"started,omitempty"`
	Progress float64    `json:"progress"`
	Left     string     `json:"left,omitempty"`
	Errors   string     `json:"errors,omitempty"`
	Error    string     `json:"error,omitempty"`
	Next     *time.Time `json:"next,omitempty"`
	Level    string     `json:"level"`
	LastText string     `json:"lastText,omitempty"`
}

type smartDTO struct {
	Loading bool   `json:"loading"`
	Known   bool   `json:"known"`
	OK      bool   `json:"ok"`
	Temp    int    `json:"temp"`
	Hours   int    `json:"hours"`
	Wear    int    `json:"wear"`
	Realloc int    `json:"realloc"`
	Error   string `json:"error,omitempty"`
}

type diskDTO struct {
	Name      string   `json:"name"`
	Path      string   `json:"path"`
	Size      uint64   `json:"size"`
	Model     string   `json:"model"`
	Bus       string   `json:"bus"`
	Role      string   `json:"role"`
	Pool      bool     `json:"pool"`
	Backup    bool     `json:"backup"`
	Adoptable bool     `json:"adoptable"`
	Info      []string `json:"info,omitempty"`
	Smart     smartDTO `json:"smart"`
}

type storageDTO struct {
	PoolLabel    string          `json:"poolLabel"`
	PoolLoading  bool            `json:"poolLoading"`
	PoolError    string          `json:"poolError,omitempty"`
	Mounted      bool            `json:"mounted"`
	Point        string          `json:"point"`
	HealthLevel  string          `json:"healthLevel"`
	HealthText   string          `json:"healthText"`
	Size         uint64          `json:"size"`
	Used         uint64          `json:"used"`
	Free         uint64          `json:"free"`
	Frac         float64         `json:"frac"`
	Alloc        []allocDTO      `json:"alloc"`
	Devices      []poolDeviceDTO `json:"devices"`
	Detailed     bool            `json:"detailed"`
	DetailError  string          `json:"detailError,omitempty"`
	Scrub        scrubDTO        `json:"scrub"`
	Disks        []diskDTO       `json:"disks"`
	DisksLoading bool            `json:"disksLoading"`
	DisksError   string          `json:"disksError,omitempty"`
}

type snapshotDTO struct {
	ID      string    `json:"id"`
	ShortID string    `json:"shortId"`
	Time    time.Time `json:"time"`
	Tags    []string  `json:"tags"`
	Added   *uint64   `json:"added,omitempty"`
	Files   *uint     `json:"files,omitempty"`
	Size    *uint64   `json:"size,omitempty"`
}

type backupsDTO struct {
	R2Level          string        `json:"r2Level"`
	R2State          string        `json:"r2State"`
	R2Running        bool          `json:"r2Running"`
	R2Exited         *time.Time    `json:"r2Exited,omitempty"`
	R2Next           *time.Time    `json:"r2Next,omitempty"`
	NewestDB         *time.Time    `json:"newestDb,omitempty"`
	NewestFiles      *time.Time    `json:"newestFiles,omitempty"`
	DriveLoading     bool          `json:"driveLoading"`
	DriveMounted     bool          `json:"driveMounted"`
	DriveSource      string        `json:"driveSource,omitempty"`
	DriveMount       string        `json:"driveMount"`
	DriveLast        *time.Time    `json:"driveLast,omitempty"`
	DriveLevel       string        `json:"driveLevel"`
	DrivePluggedAs   string        `json:"drivePluggedAs,omitempty"`
	BackupLabel      string        `json:"backupLabel"`
	Snapshots        []snapshotDTO `json:"snapshots"`
	SnapshotsOK      bool          `json:"snapshotsOk"`
	SnapshotsLoading bool          `json:"snapshotsLoading"`
	SnapshotsError   string        `json:"snapshotsError,omitempty"`
}

type deploymentDTO struct {
	Role      string    `json:"role"`
	Level     string    `json:"level"`
	Name      string    `json:"name"`
	Timestamp time.Time `json:"timestamp"`
	Tag       string    `json:"tag"`
	Digest    string    `json:"digest"`
	Booted    bool      `json:"booted"`
	Staged    bool      `json:"staged"`
}

type systemDTO struct {
	Hostname         string          `json:"hostname"`
	Version          string          `json:"version"`
	Commit           string          `json:"commit"`
	Image            string          `json:"image"`
	Tag              string          `json:"tag"`
	Pinned           bool            `json:"pinned"`
	Kernel           string          `json:"kernel"`
	UptimeSec        float64         `json:"uptimeSec"`
	NextUpdateCheck  *time.Time      `json:"nextUpdateCheck,omitempty"`
	NextRebootWindow *time.Time      `json:"nextRebootWindow,omitempty"`
	OstreeOK         bool            `json:"ostreeOk"`
	OstreeLoading    bool            `json:"ostreeLoading"`
	OstreeError      string          `json:"ostreeError,omitempty"`
	OstreeBusy       bool            `json:"ostreeBusy"`
	PendingUpdate    string          `json:"pendingUpdate,omitempty"`
	StagedName       string          `json:"stagedName,omitempty"`
	CanRollback      bool            `json:"canRollback"`
	Deployments      []deploymentDTO `json:"deployments"`
}

type routeDTO struct {
	Port     string `json:"port"`
	Target   string `json:"target"`
	ServedBy string `json:"servedBy"`
}

type ifaceDTO struct {
	Name   string    `json:"name"`
	State  string    `json:"state"`
	Level  string    `json:"level"`
	Addrs  []string  `json:"addrs"`
	Speed  int       `json:"speed"`
	RxRate float64   `json:"rxRate"`
	TxRate float64   `json:"txRate"`
	Hist   []float64 `json:"hist"`
}

type peerDTO struct {
	Name     string     `json:"name"`
	OS       string     `json:"os"`
	IP       string     `json:"ip"`
	Online   bool       `json:"online"`
	Active   bool       `json:"active"`
	Direct   bool       `json:"direct"`
	Relay    string     `json:"relay,omitempty"`
	ExitNode bool       `json:"exitNode"`
	LastSeen *time.Time `json:"lastSeen,omitempty"`
	Level    string     `json:"level"`
	Status   string     `json:"status"`
}

type networkDTO struct {
	TailnetOK      bool       `json:"tailnetOk"`
	TailnetLoading bool       `json:"tailnetLoading"`
	TailnetError   string     `json:"tailnetError,omitempty"`
	State          string     `json:"state"`
	Level          string     `json:"level"`
	DNS            string     `json:"dns"`
	IPs            []string   `json:"ips"`
	Tags           []string   `json:"tags"`
	ExitOption     bool       `json:"exitOption"`
	Version        string     `json:"version"`
	Health         []string   `json:"health"`
	Routes         []routeDTO `json:"routes"`
	ServeError     string     `json:"serveError,omitempty"`
	Interfaces     []ifaceDTO `json:"interfaces"`
	IfacesLoading  bool       `json:"ifacesLoading"`
	IfacesError    string     `json:"ifacesError,omitempty"`
	Peers          []peerDTO  `json:"peers"`
	OnlinePeers    int        `json:"onlinePeers"`
}

type trafficDTO struct {
	OK          bool       `json:"ok"`
	Loading     bool       `json:"loading"`
	Error       string     `json:"error,omitempty"`
	Requests    int        `json:"requests"`
	TotalReqs   int        `json:"totalReqs"`
	Visits      int        `json:"visits"`
	PageViews   int        `json:"pageViews"`
	Bytes       uint64     `json:"bytes"`
	CachedReqs  int        `json:"cachedReqs"`
	CachedBytes uint64     `json:"cachedBytes"`
	Stopped     int        `json:"stopped"`
	BotReqs     int        `json:"botReqs"`
	Status4xx   float64    `json:"status4xx"`
	Status5xx   float64    `json:"status5xx"`
	OriginP50   float64    `json:"originP50"`
	OriginP95   float64    `json:"originP95"`
	Hist        []float64  `json:"hist"`
	HistStopped []float64  `json:"histStopped"`
	Countries   []countDTO `json:"countries"`
	Paths       []countDTO `json:"paths"`
	Statuses    []countDTO `json:"statuses"`
	Cache       []countDTO `json:"cache"`
	Security    []countDTO `json:"security"`
	Bots        []countDTO `json:"bots"`
}

type visitorDTO struct {
	IP       string            `json:"ip"`
	Country  string            `json:"country"`
	Agent    string            `json:"agent"`
	AgentBox string            `json:"agentName"`
	Referer  string            `json:"referer,omitempty"`
	First    time.Time         `json:"first"`
	Last     time.Time         `json:"last"`
	Requests int               `json:"requests"`
	Status   int               `json:"status"`
	Paths    []string          `json:"paths"`
	CF       map[string]string `json:"cf"`
	Bot      bool              `json:"bot"`
}

type visitsDTO struct {
	OK            bool         `json:"ok"`
	Loading       bool         `json:"loading"`
	Error         string       `json:"error,omitempty"`
	Requests      int          `json:"requests"`
	TotalVisitors int          `json:"totalVisitors"`
	HiddenBots    int          `json:"hiddenBots"`
	GapAt         *time.Time   `json:"gapAt,omitempty"`
	Items         []visitorDTO `json:"items"`
}

type allowedDTO struct {
	Traffic trafficDTO `json:"traffic"`
	Visits  visitsDTO  `json:"visits"`
}

type shieldEventDTO struct {
	At      time.Time `json:"at"`
	Source  string    `json:"source"`
	What    string    `json:"what"`
	Blocker string    `json:"blocker"`
	Rule    string    `json:"rule"`
	Ray     string    `json:"ray"`
	IP      string    `json:"ip"`
	ASN     string    `json:"asn"`
	Country string    `json:"country"`
	Method  string    `json:"method"`
	Host    string    `json:"host"`
	Path    string    `json:"path"`
	Agent   string    `json:"agent"`
	Count   int       `json:"count"`
}

type blockedDTO struct {
	Traffic       trafficDTO       `json:"traffic"`
	StopsOK       bool             `json:"stopsOk"`
	StopsLoading  bool             `json:"stopsLoading"`
	StopsError    string           `json:"stopsError,omitempty"`
	Events        []shieldEventDTO `json:"events"`
	Blockers      []countDTO       `json:"blockers"`
	SecurityChart []countDTO       `json:"security"`
}

func toCounts(cs []count) []countDTO {
	out := make([]countDTO, len(cs))
	for i, c := range cs {
		out[i] = countDTO{Label: c.label, N: c.n}
	}
	return out
}

func optTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	v := t
	return &v
}

func (h *hub) viewFor(tab, window string, bots bool) stateDTO {
	win, _ := validWindow(window)
	h.mu.RLock()
	defer h.mu.RUnlock()

	st := stateDTO{
		Meta:    h.metaLocked(),
		Summary: h.navSummaryLocked(),
		Tab:     tab,
		Window:  win,
		Bots:    bots,
		Tasks:   h.tasksLocked(),
	}
	switch tab {
	case "containers":
		v := h.containersDTOLocked()
		st.Containers = &v
	case "services":
		v := h.servicesDTOLocked()
		st.Services = &v
	case "storage":
		v := h.storageDTOLocked()
		st.Storage = &v
	case "backups":
		v := h.backupsDTOLocked()
		st.Backups = &v
	case "system":
		v := h.systemDTOLocked()
		st.System = &v
	case "network":
		v := h.networkDTOLocked()
		st.Network = &v
	case "allowed":
		v := h.allowedDTOLocked(win, bots)
		st.Allowed = &v
	case "blocked":
		v := h.blockedDTOLocked(win)
		st.Blocked = &v
	case "logs":
		// logs stream separately
	default:
		st.Tab = "overview"
		v := h.overviewDTOLocked(win)
		st.Overview = &v
	}
	return st
}

func (h *hub) navSummaryLocked() navSummaryDTO {
	s := &h.s
	out := navSummaryDTO{
		ContainersLevel: "none",
		PoolLevel:       "none",
		BackupLevel:     "none",
		TailnetLevel:    "none",
		ScrubActive:     h.scrubbingLocked() || (s.scrub.ok && s.scrub.val.status == "running"),
	}

	if s.pods.ok {
		out.ContainersReady = true
		cs := h.containersLocked()
		out.ContainersTotal = len(cs)
		out.ContainerList = make([]navSummaryContainerDTO, 0, len(cs))
		worstLv := lvOK
		if len(cs) == 0 {
			worstLv = lvWarn
		}
		for _, c := range cs {
			lv, _ := c.state()
			if c.running {
				out.ContainersRunning++
			}
			if lv != lvOK {
				out.ContainersSick++
				worstLv = worst(worstLv, lv)
			}
			if c.pending == "pending" {
				out.ContainersPending++
			}
			out.ContainerList = append(out.ContainerList, navSummaryContainerDTO{
				Name:    c.q.name,
				Unit:    c.q.unit,
				Running: c.running,
				Level:   lv.String(),
			})
		}
		out.ContainersLevel = worstLv.String()
	} else if s.pods.err != nil {
		out.ContainersReady = true
		out.ContainersLevel = "bad"
	}

	if s.failed.ok {
		out.FailedReady = true
		out.FailedUnits = len(s.failed.val)
	}

	if s.pool.ok {
		out.PoolReady = true
		out.PoolMounted = s.pool.val.mounted
		lv, _ := s.pool.val.health()
		out.PoolLevel = lv.String()
		out.PoolFrac = s.pool.val.frac()
	} else if s.pool.err != nil {
		out.PoolReady = true
		out.PoolLevel = "bad"
	}

	if s.units.ok {
		bkp := h.overviewBackupsLocked()
		out.BackupLevel = bkp.Level
		out.BackupRunning = h.unitLocked("citrine-backup.service").active == "activating" || s.drive.val.mounted
	}

	if s.ostree.ok {
		out.OSUpdatePending = s.ostree.val.update
		if staged, ok := s.ostree.val.staged(); ok {
			out.OSStaged = staged.name()
		}
		if booted, ok := s.ostree.val.booted(); ok {
			t := booted.tag()
			out.OSPinned = t != "" && t != "latest"
		}
	}

	if s.tailnet.ok {
		out.TailnetReady = true
		tn := s.tailnet.val
		lv := lvOK
		if tn.state != "Running" {
			lv = lvBad
		} else if !tn.self.online {
			lv = lvWarn
		}
		out.TailnetLevel = lv.String()
		for _, p := range tn.peers {
			if p.online {
				out.OnlinePeers++
			}
		}
	} else if s.tailnet.err != nil {
		out.TailnetReady = true
		out.TailnetLevel = "bad"
	}

	return out
}

func (h *hub) metaLocked() metaDTO {
	sudoMode := "asks"
	switch h.s.sudo {
	case sudoFree:
		sudoMode = "free"
	case sudoAbsent:
		sudoMode = "absent"
	case sudoUnknown:
		sudoMode = "unknown"
	}
	mismatch := ""
	if uid := h.cfg.uid(); uid >= 0 && os.Geteuid() != uid {
		mismatch = currentUser()
	}
	busy := h.scrubbingLocked()
	for _, m := range h.meta {
		if m.busy {
			busy = true
			break
		}
	}
	if !busy {
		for _, b := range h.cfBusy {
			if b {
				busy = true
				break
			}
		}
	}
	if !busy {
		for _, t := range h.tasks {
			t.mu.Lock()
			r := t.running
			t.mu.Unlock()
			if r {
				busy = true
				break
			}
		}
	}
	return metaDTO{
		Hostname:      h.host,
		Site:          h.siteLocked(),
		Version:       h.rel.version,
		Commit:        h.rel.short(),
		Kernel:        h.kernel,
		Timezone:      h.cfg["TIMEZONE"],
		UptimeSec:     h.s.sys.uptime.Seconds(),
		ServerTime:    time.Now(),
		ShieldEnabled: h.cfg["SHIELD"] == "yes",
		AgyInstalled:  agyInstalled(),
		SudoMode:      sudoMode,
		UserMismatch:  mismatch,
		Busy:          busy,
	}
}

func (h *hub) tasksLocked() []taskDTO {
	out := make([]taskDTO, len(h.tasks))
	for i, t := range h.tasks {
		out[i] = t.snapshot()
	}
	return out
}

func (h *hub) overviewDTOLocked(win string) overviewDTO {
	s := &h.s
	var health []healthRowDTO

	if s.pods.ok {
		cs := h.containersLocked()
		up, sick, sickLv := 0, []string{}, lvWarn
		for _, c := range cs {
			lv, st := c.state()
			if lv == lvOK {
				up++
			} else {
				sick = append(sick, c.q.name+" "+st)
				sickLv = worst(sickLv, lv)
			}
		}
		switch {
		case len(cs) == 0:
			health = append(health, healthRowDTO{Label: "Containers", Level: "warn", Text: "no quadlets found"})
		case len(sick) == 0:
			health = append(health, healthRowDTO{Label: "Containers", Level: "ok", Text: fmt.Sprintf("%d of %d up", up, len(cs))})
		default:
			health = append(health, healthRowDTO{Label: "Containers", Level: sickLv.String(), Text: strings.Join(sick, ", ")})
		}
	} else if s.pods.err != nil {
		health = append(health, healthRowDTO{Label: "Containers", Level: "bad", Text: errText(s.pods.err)})
	} else {
		health = append(health, healthRowDTO{Label: "Containers", Level: "none", Text: "checking", Loading: true})
	}

	if s.pool.ok {
		lv, text := s.pool.val.health()
		if s.pool.val.mounted {
			text += " · " + pct(s.pool.val.frac()) + " used"
		}
		health = append(health, healthRowDTO{Label: "Pool", Level: lv.String(), Text: text})
	} else if s.pool.err != nil {
		health = append(health, healthRowDTO{Label: "Pool", Level: "bad", Text: errText(s.pool.err)})
	} else {
		health = append(health, healthRowDTO{Label: "Pool", Level: "none", Text: "checking", Loading: true})
	}

	if s.tailnet.ok {
		tn := s.tailnet.val
		lv, text := lvOK, "online · "+tn.ip4()
		if tn.state != "Running" {
			lv, text = lvBad, strings.ToLower(tn.state)
		} else if !tn.self.online {
			lv, text = lvWarn, "connected, control plane unreachable"
		}
		health = append(health, healthRowDTO{Label: "Tailnet", Level: lv.String(), Text: text})
	} else if s.tailnet.err != nil {
		health = append(health, healthRowDTO{Label: "Tailnet", Level: "bad", Text: errText(s.tailnet.err)})
	} else {
		health = append(health, healthRowDTO{Label: "Tailnet", Level: "none", Text: "checking", Loading: true})
	}

	health = append(health, h.overviewBackupsLocked(), h.overviewUpdatesLocked())

	tr := s.traffic[trafficKey{window: win, bots: false}]
	if tr.ok {
		v := tr.val
		vis := v.overviewVisits
		if vis == 0 {
			vis = v.visits
		}
		health = append(health, healthRowDTO{Label: "Cloudflare", Level: "info", Text: plural(vis, "visit", "visits") + " · " + commas(v.stopped) + " stopped · " + win})
	} else if tr.err != nil {
		health = append(health, healthRowDTO{Label: "Cloudflare", Level: "none", Text: errText(tr.err)})
	} else {
		health = append(health, healthRowDTO{Label: "Cloudflare", Level: "none", Text: "checking", Loading: true})
	}

	if s.failed.ok {
		if n := len(s.failed.val); n > 0 {
			names := make([]string, 0, n)
			for _, f := range s.failed.val {
				names = append(names, baseName(f.name))
			}
			health = append(health, healthRowDTO{Label: "Units", Level: "bad", Text: "failed: " + strings.Join(names, ", ")})
		} else {
			health = append(health, healthRowDTO{Label: "Units", Level: "ok", Text: "nothing failed"})
		}
	} else if s.failed.err != nil {
		health = append(health, healthRowDTO{Label: "Units", Level: "bad", Text: errText(s.failed.err)})
	} else {
		health = append(health, healthRowDTO{Label: "Units", Level: "none", Text: "checking", Loading: true})
	}

	var alerts []alertDTO
	if s.alerts.ok {
		for i := len(s.alerts.val) - 1; i >= 0 && len(alerts) < 6; i-- {
			e := s.alerts.val[i]
			alerts = append(alerts, alertDTO{At: e.at, Source: baseName(e.source), Msg: e.msg})
		}
	}

	var timers []unit
	for _, u := range s.units.val.units {
		if strings.HasSuffix(u.id, ".timer") && !u.next.IsZero() && u.id != "citrine-site-poll.timer" {
			timers = append(timers, u)
		}
	}
	for _, u := range s.userUnits.val.units {
		if strings.HasSuffix(u.id, ".timer") && !u.next.IsZero() {
			timers = append(timers, u)
		}
	}
	sort.Slice(timers, func(i, j int) bool {
		if !timers[i].next.Equal(timers[j].next) {
			return timers[i].next.Before(timers[j].next)
		}
		return timers[i].id < timers[j].id
	})
	upcoming := make([]timerDTO, 0, len(timers))
	for _, u := range timers {
		upcoming = append(upcoming, timerDTO{ID: u.id, Name: timerName(u), Next: u.next})
	}

	var memUsed uint64
	if s.sys.memTotal > 0 {
		memUsed = s.sys.memTotal - min(s.sys.memTotal, s.sys.memAvail)
	}
	return overviewDTO{
		Health:        health,
		CPU:           s.cpu,
		CPUHist:       slices.Clone(s.cpuHist),
		Mem:           s.mem,
		MemUsed:       memUsed,
		MemTotal:      s.sys.memTotal,
		PoolMounted:   s.pool.val.mounted,
		PoolOK:        s.pool.ok,
		PoolLoading:   !s.pool.ok && s.pool.err == nil,
		PoolFrac:      s.pool.val.frac(),
		PoolUsed:      s.pool.val.used(),
		PoolSize:      s.pool.val.size,
		RxRate:        s.rx,
		TxRate:        s.tx,
		NetHist:       slices.Clone(s.netHist),
		Temp:          s.sys.temp,
		TempLevel:     tempLevel(s.sys.temp).String(),
		Load:          s.sys.load,
		Cores:         s.sys.cores,
		Kernel:        h.kernel,
		Alerts:        alerts,
		AlertsLoading: !s.alerts.ok && s.alerts.err == nil,
		AlertsError:   errText(s.alerts.err),
		Upcoming:      upcoming,
		UnitsLoading:  !s.units.ok && s.units.err == nil,
	}
}

func (h *hub) overviewBackupsLocked() healthRowDTO {
	if !h.s.units.ok {
		return healthRowDTO{Label: "Backups", Level: "none", Text: "checking", Loading: true}
	}
	u := h.unitLocked("citrine-backup.service")
	lv := lvOK
	r2 := "R2 never"
	switch {
	case u.active == "activating":
		lv, r2 = lvInfo, "R2 running now"
	case u.exited.IsZero():
		lv = lvWarn
	case u.result != "success":
		lv, r2 = lvBad, "R2 failed "+ago(u.exited)
	default:
		r2 = "R2 " + ago(u.exited)
		if time.Since(u.exited) > 36*time.Hour {
			lv = lvWarn
		}
	}
	d := h.s.drive.val
	dr := "drive never"
	switch {
	case !h.s.drive.ok && h.s.drive.err == nil:
		dr = "drive checking"
	case d.mounted:
		dr = "drive backing up now"
	case !d.last.IsZero():
		dr = "drive " + ago(d.last)
		if time.Since(d.last) > 60*24*time.Hour {
			lv = worst(lv, lvWarn)
		}
	}
	return healthRowDTO{Label: "Backups", Level: lv.String(), Text: r2 + " · " + dr}
}

func (h *hub) overviewUpdatesLocked() healthRowDTO {
	r := h.s.ostree
	if !r.ok {
		if r.err != nil {
			return healthRowDTO{Label: "Updates", Level: "none", Text: errText(r.err)}
		}
		return healthRowDTO{Label: "Updates", Level: "none", Text: "checking", Loading: true}
	}
	booted, _ := r.val.booted()
	switch staged, ok := r.val.staged(); {
	case r.val.busy:
		return healthRowDTO{Label: "Updates", Level: "info", Text: "rpm-ostree is working"}
	case ok:
		next := h.unitLocked("citrine-reboot.timer").next
		return healthRowDTO{Label: "Updates", Level: "info", Text: staged.name() + " staged · reboots " + clock(next)}
	case booted.tag() != "" && booted.tag() != "latest":
		return healthRowDTO{Label: "Updates", Level: "warn", Text: "pinned to " + booted.tag() + " — nothing updates"}
	}
	return healthRowDTO{Label: "Updates", Level: "ok", Text: "following latest · nothing staged"}
}

func (h *hub) containersDTOLocked() containersDTO {
	out := containersDTO{
		QuadletsDir: h.cfg.quadlets(),
		Loading:     !h.s.pods.ok && h.s.pods.err == nil,
		Checking:    h.meta[kPending].busy,
		Error:       errText(h.s.pods.err),
	}
	if !h.s.pods.ok {
		return out
	}
	cs := h.containersLocked()
	out.Items = make([]containerDTO, 0, len(cs))
	for _, ct := range cs {
		lv, st := ct.state()
		actionKind := "pull"
		buildName := h.containerBuiltLocked(ct)
		if buildName != "" {
			actionKind = "build"
		} else if h.containerOursLocked(ct) {
			actionKind = "deploy"
		}
		canRollback := h.containerOursLocked(ct) && hasTag(h.s.images.val, h.containerPreviousLocked(ct))
		var appDTO *containerAppDTO
		if ct.app != nil {
			appDTO = &containerAppDTO{
				Name:       ct.app.name,
				Containers: ct.app.containers(),
				Join:       slices.Clone(ct.app.join),
				Serve:      slices.Clone(ct.app.serve),
			}
		}
		impact := ct.q.impact
		if impact == "" {
			impact = "It's briefly unavailable."
		}
		out.Items = append(out.Items, containerDTO{
			Name:         ct.q.name,
			Unit:         ct.q.unit,
			State:        st,
			Level:        lv.String(),
			Running:      ct.running,
			Active:       ct.unit.active,
			SubState:     ct.unit.sub,
			Since:        optTime(ct.unit.since),
			Restarts:     ct.unit.restarts,
			UpSec:        ct.up().Seconds(),
			HasStats:     ct.hasStat,
			CPU:          ct.stats.cpu,
			Mem:          ct.stats.mem,
			Pids:         ct.stats.pids,
			Image:        ct.q.image,
			ShortImage:   shortImage(ct.q.image),
			ImageCreated: optTime(ct.image.created),
			ImageDigest:  shortDigest(ct.image.digest),
			Pending:      ct.pending,
			AutoUpdate:   ct.q.autoUpdate,
			Networks:     slices.Clone(ct.q.networks),
			Ports:        slices.Clone(ct.q.ports),
			Description:  ct.q.description,
			Impact:       impact,
			ActionKind:   actionKind,
			BuildName:    buildName,
			CanRollback:  canRollback,
			App:          appDTO,
		})
	}
	return out
}

func serviceWarning(name, verb string) string {
	switch {
	case name == "tailscaled.service" && verb != "start":
		return "Tailscale rides on it — the dashboard and tailnet URLs go dark until it's back."
	case name == "citrine-dashboard.service" && verb == "stop":
		return "Stops the web dashboard — you'll need SSH to start it again."
	case name == "citrine-dashboard.service" && verb == "restart":
		return "Briefly disconnects the dashboard while it restarts."
	case name == "sshd.service" && verb != "start":
		return "Plain SSH, which answers only on the tailnet. Tailscale SSH doesn't need it."
	case name == "citrine-reboot.service":
		return "Reboots right away if a new Citrine is staged."
	case name == "citrine-backup.service":
		return "Dumps the databases and sends them and the rest of the nightly set to R2."
	case name == "citrine-scrub.service":
		return "Reads every block on the pool and checks it. It runs at idle priority but can take hours."
	case name == "citrine-pool-heal.service":
		return "Drops a missing device and rebalances back to RAID1 if it needs to. Hours, if it does anything."
	case name == "podman-auto-update.service":
		return "Pulls updated images and restarts what changed."
	case name == "rpm-ostreed-automatic.service":
		return "Checks for a new Citrine and applies it — the policy reboots as soon as it stages."
	case name == "citrine-site.service":
		return "Fetches the site, applies its citrine/ and builds what BUILD names if anything changed, restarting the containers it touches. citrine-site-poll starts it when the site's branch moves."
	case name == "citrine-site-poll.service":
		return "Asks the site's repository where its branch is and syncs if that isn't what's applied. A commit whose sync failed waits an hour unless a newer one lands."
	case name == "citrine-cloudflare.service":
		return "Deploys the shield's Worker and WAF rules to the zone while it's on, if they aren't already the ones there."
	case name == "citrine-first-boot.service":
		return "Does nothing once first boot has finished — System › Run first boot runs it again."
	}
	return "Runs systemctl " + verb + " " + name + "."
}

func (h *hub) servicesDTOLocked() servicesDTO {
	out := servicesDTO{
		Loading: !h.s.units.ok && h.s.units.err == nil,
		Error:   errText(h.s.units.err),
	}
	if !h.s.units.ok {
		return out
	}
	var timers, services []unit
	for _, u := range h.s.units.val.units {
		if u.load == "not-found" {
			continue
		}
		if strings.HasSuffix(u.id, ".timer") {
			timers = append(timers, u)
		} else {
			services = append(services, u)
		}
	}
	for _, name := range userExtras {
		u, ok := h.s.userUnits.val.units[name]
		if !ok || u.load == "not-found" {
			continue
		}
		if strings.HasSuffix(u.id, ".timer") {
			timers = append(timers, u)
		} else {
			services = append(services, u)
		}
	}
	sort.Slice(timers, func(i, j int) bool {
		if timers[i].next.IsZero() != timers[j].next.IsZero() {
			return !timers[i].next.IsZero()
		}
		if !timers[i].next.Equal(timers[j].next) {
			return timers[i].next.Before(timers[j].next)
		}
		return timers[i].id < timers[j].id
	})
	sort.Slice(services, func(i, j int) bool {
		ci, cj := strings.HasPrefix(services[i].id, "citrine-"), strings.HasPrefix(services[j].id, "citrine-")
		if ci != cj {
			return ci
		}
		if services[i].user != services[j].user {
			return !services[i].user
		}
		return services[i].id < services[j].id
	})
	for _, u := range timers {
		target := u.id
		if u.triggers != "" {
			target = u.triggers
		}
		svc := h.unitForLocked(u.triggers, u.user)
		lv, text := svc.lastRun()
		runningNow := svc.active == "activating"
		if runningNow {
			lv, text = lvInfo, "running now"
		}
		out.Scheduled = append(out.Scheduled, serviceRowDTO{
			ID:          u.id,
			Target:      target,
			Name:        timerName(u),
			User:        u.user,
			Timer:       true,
			Next:        optTime(u.next),
			LastLevel:   lv.String(),
			LastText:    text,
			RunningNow:  runningNow,
			Description: svc.description,
			WarnStart:   serviceWarning(target, "start"),
			WarnRestart: serviceWarning(target, "restart"),
			WarnStop:    serviceWarning(target, "stop"),
		})
	}
	for _, u := range services {
		lv, st := u.state()
		out.Services = append(out.Services, serviceRowDTO{
			ID:          u.id,
			Target:      u.id,
			Name:        baseName(u.id),
			User:        u.user,
			Level:       lv.String(),
			State:       st,
			Since:       optTime(u.since),
			Description: u.description,
			WarnStart:   serviceWarning(u.id, "start"),
			WarnRestart: serviceWarning(u.id, "restart"),
			WarnStop:    serviceWarning(u.id, "stop"),
		})
	}
	for _, fu := range h.s.failed.val {
		u := h.unitForLocked(fu.name, fu.user)
		if u.id == "" {
			u = unit{id: fu.name, description: fu.description, active: "failed", user: fu.user}
		}
		lv, st := u.state()
		out.Failed = append(out.Failed, serviceRowDTO{
			ID:          u.id,
			Target:      u.id,
			Name:        baseName(u.id),
			User:        u.user,
			Failed:      true,
			Level:       lv.String(),
			State:       st,
			Since:       optTime(u.since),
			Description: u.description,
			WarnStart:   serviceWarning(u.id, "start"),
			WarnRestart: serviceWarning(u.id, "restart"),
			WarnStop:    serviceWarning(u.id, "stop"),
		})
	}
	return out
}

func (h *hub) storageDTOLocked() storageDTO {
	p := h.s.pool.val
	lv, healthText := p.health()
	out := storageDTO{
		PoolLabel:    h.cfg["POOL_LABEL"],
		PoolLoading:  !h.s.pool.ok && h.s.pool.err == nil,
		PoolError:    errText(h.s.pool.err),
		Mounted:      p.mounted,
		Point:        p.point,
		HealthLevel:  lv.String(),
		HealthText:   healthText,
		Size:         p.size,
		Used:         p.used(),
		Free:         p.free,
		Frac:         p.frac(),
		Detailed:     p.detailed,
		DetailError:  errText(p.detail),
		DisksLoading: !h.s.disks.ok && h.s.disks.err == nil,
		DisksError:   errText(h.s.disks.err),
	}
	for _, al := range p.alloc {
		out.Alloc = append(out.Alloc, allocDTO{Kind: al.kind, Profile: al.profile})
	}
	for _, d := range p.devices {
		path := d.path
		if path == "" {
			path = fmt.Sprintf("devid %d", d.devid)
		}
		out.Devices = append(out.Devices, poolDeviceDTO{
			DevID:   d.devid,
			Path:    path,
			Size:    d.size,
			Used:    d.used,
			Missing: d.missing,
			Errors:  d.errorCount(),
		})
	}

	u := h.unitLocked("citrine-scrub.service")
	next := h.unitLocked("citrine-scrub.timer").next
	sc := h.s.scrub
	scrubOut := scrubDTO{
		Active:   u.active == "activating" || (sc.ok && sc.val.status == "running"),
		Status:   sc.val.status,
		Started:  optTime(sc.val.started),
		Progress: sc.val.progress,
		Left:     sc.val.left,
		Errors:   sc.val.errors,
		Error:    errText(sc.err),
		Next:     optTime(next),
		Level:    "none",
	}
	if scrubOut.Active {
		scrubOut.Level = "info"
	} else if sc.ok && sc.val.status != "" {
		scrubOut.Level = "ok"
		if sc.val.errors != "" && !strings.Contains(sc.val.errors, "no errors") {
			scrubOut.Level = "bad"
		}
	} else if !u.exited.IsZero() {
		ulv, utext := u.lastRun()
		scrubOut.Level = ulv.String()
		scrubOut.LastText = utext
	}
	out.Scrub = scrubOut

	if h.s.disks.ok {
		for _, d := range h.s.disks.val {
			sm, hasSM := h.s.smart.val[d.name]
			smDTO := smartDTO{Loading: !hasSM && h.meta[kSmart].busy}
			if hasSM {
				smDTO = smartDTO{
					Known:   sm.known,
					OK:      sm.ok,
					Temp:    sm.temp,
					Hours:   sm.hours,
					Wear:    sm.wear,
					Realloc: sm.realloc,
					Error:   errText(sm.err),
				}
			}
			var info []string
			if d.role != "blank" {
				info = slices.Concat(d.fstypes, d.labels)
			}
			out.Disks = append(out.Disks, diskDTO{
				Name:      d.name,
				Path:      d.path,
				Size:      d.size,
				Model:     d.model,
				Bus:       d.tran,
				Role:      d.role,
				Pool:      d.pool,
				Backup:    d.backup,
				Adoptable: d.adoptable(),
				Info:      info,
				Smart:     smDTO,
			})
		}
	}
	return out
}

func (h *hub) backupsDTOLocked() backupsDTO {
	u := h.unitLocked("citrine-backup.service")
	timer := h.unitLocked("citrine-backup.timer")
	r2Lv, r2State := lvWarn, "hasn't run yet"
	switch {
	case u.active == "activating":
		r2Lv, r2State = lvInfo, "backing up now"
	case u.exited.IsZero():
		r2Lv, r2State = lvWarn, "hasn't run yet"
	case u.result == "success":
		r2Lv, r2State = lvOK, "backed up "+ago(u.exited)
	default:
		r2Lv, r2State = lvBad, "failed "+ago(u.exited)
	}
	d := h.s.drive.val
	drLv := lvWarn
	switch {
	case d.mounted:
		drLv = lvInfo
	case !d.last.IsZero():
		drLv = lvOK
		if time.Since(d.last) > 60*24*time.Hour {
			drLv = lvWarn
		}
	}
	plugged := ""
	for _, dk := range h.s.disks.val {
		if dk.backup {
			plugged = dk.name
		}
	}
	out := backupsDTO{
		R2Level:          r2Lv.String(),
		R2State:          r2State,
		R2Running:        u.active == "activating",
		R2Exited:         optTime(u.exited),
		R2Next:           optTime(timer.next),
		DriveLoading:     !h.s.drive.ok && h.s.drive.err == nil,
		DriveMounted:     d.mounted,
		DriveSource:      d.source,
		DriveMount:       h.cfg["BACKUP_MOUNT"],
		DriveLast:        optTime(d.last),
		DriveLevel:       drLv.String(),
		DrivePluggedAs:   plugged,
		BackupLabel:      h.cfg["BACKUP_LABEL"],
		SnapshotsOK:      h.s.snapshots.ok,
		SnapshotsLoading: !h.s.snapshots.ok && h.s.snapshots.err == nil,
		SnapshotsError:   errText(h.s.snapshots.err),
	}
	if h.s.snapshots.ok {
		if db, ok := newestTagged(h.s.snapshots.val, "db"); ok {
			out.NewestDB = optTime(db.Time)
		}
		if files, ok := newestTagged(h.s.snapshots.val, "files"); ok {
			out.NewestFiles = optTime(files.Time)
		}
		for _, sn := range h.s.snapshots.val {
			dto := snapshotDTO{
				ID:      sn.ID,
				ShortID: sn.short(),
				Time:    sn.Time,
				Tags:    slices.Clone(sn.Tags),
			}
			if sn.Summary != nil {
				a := sn.Summary.DataAdded
				f := sn.Summary.TotalFilesProcessed
				sz := sn.Summary.TotalBytesProcessed
				dto.Added, dto.Files, dto.Size = &a, &f, &sz
			}
			out.Snapshots = append(out.Snapshots, dto)
		}
	}
	return out
}

func (h *hub) systemDTOLocked() systemDTO {
	r := h.s.ostree
	booted, hasBooted := r.val.booted()
	staged, hasStaged := r.val.staged()
	rollback, hasRollback := r.val.rollback()
	upd := h.unitLocked("rpm-ostreed-automatic.timer")
	reboot := h.unitLocked("citrine-reboot.timer")

	out := systemDTO{
		Hostname:         h.host,
		Version:          h.rel.version,
		Commit:           h.rel.short(),
		Kernel:           h.kernel,
		UptimeSec:        h.s.sys.uptime.Seconds(),
		NextUpdateCheck:  optTime(upd.next),
		NextRebootWindow: optTime(reboot.next),
		OstreeOK:         r.ok,
		OstreeLoading:    !r.ok && r.err == nil,
		OstreeError:      errText(r.err),
		OstreeBusy:       r.val.busy,
		PendingUpdate:    r.val.update,
		CanRollback:      hasRollback,
	}
	if hasBooted {
		out.Image = booted.image()
		out.Tag = booted.tag()
		out.Pinned = out.Tag != "" && out.Tag != "latest"
	}
	if hasStaged {
		out.StagedName = staged.name()
	}
	if r.ok {
		for _, d := range r.val.deployments {
			role, lv := "", lvNone
			switch {
			case d.booted:
				role, lv = "booted", lvOK
			case d.staged:
				role, lv = "staged", lvInfo
			case hasRollback && d.checksum == rollback.checksum:
				role = "rollback"
			}
			out.Deployments = append(out.Deployments, deploymentDTO{
				Role:      role,
				Level:     lv.String(),
				Name:      d.name(),
				Timestamp: d.timestamp,
				Tag:       d.tag(),
				Digest:    shortDigest(d.digest),
				Booted:    d.booted,
				Staged:    d.staged,
			})
		}
	}
	return out
}

func (h *hub) networkDTOLocked() networkDTO {
	r := h.s.tailnet
	out := networkDTO{
		TailnetOK:      r.ok,
		TailnetLoading: !r.ok && r.err == nil,
		TailnetError:   errText(r.err),
		ServeError:     errText(h.s.serve.err),
		IfacesLoading:  !h.s.ifaces.ok && h.s.ifaces.err == nil,
		IfacesError:    errText(h.s.ifaces.err),
	}
	if r.ok {
		tn := r.val
		lv, state := lvOK, "online"
		switch {
		case tn.state != "Running":
			lv, state = lvBad, strings.ToLower(tn.state)
		case !tn.self.online:
			lv, state = lvWarn, "control plane unreachable"
		}
		out.State = state
		out.Level = lv.String()
		out.DNS = tn.self.dns
		out.IPs = slices.Clone(tn.self.ips)
		out.Tags = slices.Clone(tn.self.tags)
		out.ExitOption = tn.self.exitOption
		out.Version = tn.version
		out.Health = slices.Clone(tn.health)

		for _, p := range tn.peers {
			plv, st := lvNone, "last seen "+ago(p.lastSeen)
			if p.online {
				out.OnlinePeers++
				plv, st = lvOK, "online"
				if p.active {
					rt := "relay " + p.relay
					if p.direct {
						rt = "direct"
					}
					st = "active · " + rt
				}
			}
			if p.exitNode {
				st += " · exit node"
			}
			ip := ""
			if len(p.ips) > 0 {
				ip = p.ips[0]
			}
			out.Peers = append(out.Peers, peerDTO{
				Name:     p.name,
				OS:       p.os,
				IP:       ip,
				Online:   p.online,
				Active:   p.active,
				Direct:   p.direct,
				Relay:    p.relay,
				ExitNode: p.exitNode,
				LastSeen: optTime(p.lastSeen),
				Level:    plv.String(),
				Status:   st,
			})
		}
	}
	for _, rt := range h.s.serve.val {
		who := h.servedByLocked(rt.target)
		if who == "" {
			who = rt.target
		}
		out.Routes = append(out.Routes, routeDTO{Port: rt.port, Target: rt.target, ServedBy: who})
	}
	for _, it := range h.s.ifaces.val {
		lv := lvNone
		switch it.state {
		case "up":
			lv = lvOK
		case "down":
			lv = lvBad
		}
		out.Interfaces = append(out.Interfaces, ifaceDTO{
			Name:   it.name,
			State:  orDash(it.state),
			Level:  lv.String(),
			Addrs:  slices.Clone(it.addrs),
			Speed:  it.speed,
			RxRate: it.rxRate,
			TxRate: it.txRate,
			Hist:   slices.Clone(h.s.ifHist[it.name]),
		})
	}
	return out
}

func (h *hub) trafficDTOLocked(win string, bots bool) trafficDTO {
	tk := trafficKey{window: win, bots: bots}
	r := h.s.traffic[tk]
	ck := fmt.Sprintf("traffic:%s:%v", win, bots)
	if !r.ok {
		return trafficDTO{
			Loading: h.cfBusy[ck] || r.err == nil,
			Error:   errText(r.err),
		}
	}
	v := r.val
	reqTotal := v.totalReqs
	if reqTotal <= 0 {
		reqTotal = v.requests
	}
	return trafficDTO{
		OK:          true,
		Loading:     h.cfBusy[ck],
		Requests:    v.requests,
		TotalReqs:   reqTotal,
		Visits:      v.visits,
		PageViews:   v.pageViews,
		Bytes:       v.bytes,
		CachedReqs:  v.cachedReqs,
		CachedBytes: v.cachedBytes,
		Stopped:     v.stopped,
		BotReqs:     v.botReqs,
		Status4xx:   v.status4xx,
		Status5xx:   v.status5xx,
		OriginP50:   v.originP50,
		OriginP95:   v.originP95,
		Hist:        slices.Clone(v.hist),
		HistStopped: slices.Clone(v.histStopped),
		Countries:   toCounts(v.countries),
		Paths:       toCounts(v.paths),
		Statuses:    toCounts(v.statuses),
		Cache:       toCounts(v.cache),
		Security:    toCounts(v.security),
		Bots:        toCounts(v.bots),
	}
}

func (h *hub) allowedDTOLocked(win string, bots bool) allowedDTO {
	trDTO := h.trafficDTOLocked(win, bots)
	vr := h.s.visits[win]
	ck := "visits:" + win
	visDTO := visitsDTO{
		OK:      vr.ok,
		Loading: !vr.ok && (h.cfBusy[ck] || vr.err == nil),
		Error:   errText(vr.err),
	}
	if vr.ok {
		v := vr.val
		visDTO.HiddenBots = max(0, v.totalVisitors-v.humanTotal)
		list := v.humans
		visDTO.Requests = v.humanReqs
		visDTO.TotalVisitors = max(len(list), v.humanTotal)
		if bots {
			list = v.visitors
			visDTO.Requests = v.requests
			visDTO.TotalVisitors = max(len(list), v.totalVisitors)
		}
		tr := h.s.traffic[trafficKey{window: win, bots: bots}]
		if !tr.ok {
			tr = h.s.traffic[trafficKey{window: win, bots: false}]
		}
		if tr.ok {
			if at, missed := missedSince(tr.val, v); missed {
				visDTO.GapAt = optTime(at)
			}
		}
		visDTO.Items = make([]visitorDTO, 0, len(list))
		for _, it := range list {
			paths := slices.Clone(it.paths)
			slices.Reverse(paths)
			cfCopy := map[string]string{}
			for k, val := range it.cf {
				cfCopy[k] = val
			}
			visDTO.Items = append(visDTO.Items, visitorDTO{
				IP:       it.ip,
				Country:  it.country,
				Agent:    it.agent,
				AgentBox: agentName(it.agent),
				Referer:  it.referer,
				First:    it.first,
				Last:     it.last,
				Requests: it.requests,
				Status:   it.status,
				Paths:    paths,
				CF:       cfCopy,
				Bot:      it.bot,
			})
		}
	}
	return allowedDTO{Traffic: trDTO, Visits: visDTO}
}

func (e shieldEvent) blocker() string {
	if e.rule != "" && (e.source == "firewallCustom" || e.source == "shield") {
		return e.rule
	}
	return e.what
}

func blockerCounts(es []shieldEvent) []count {
	n := map[string]int{}
	for _, e := range es {
		n[e.blocker()] += max(1, e.count)
	}
	out := make([]count, 0, len(n))
	for label, c := range n {
		out = append(out, count{label: label, n: c})
	}
	slices.SortFunc(out, func(a, b count) int {
		if a.n != b.n {
			return b.n - a.n
		}
		return strings.Compare(a.label, b.label)
	})
	return out
}

func (h *hub) blockedDTOLocked(win string) blockedDTO {
	trDTO := h.trafficDTOLocked(win, false)
	sr := h.s.stops[win]
	ck := "stops:" + win
	out := blockedDTO{
		Traffic:       trDTO,
		StopsOK:       sr.ok,
		StopsLoading:  !sr.ok && (h.cfBusy[ck] || sr.err == nil),
		StopsError:    errText(sr.err),
		SecurityChart: trDTO.Security,
	}
	if sr.ok {
		out.Blockers = toCounts(blockerCounts(sr.val))
		out.Events = make([]shieldEventDTO, 0, len(sr.val))
		for _, e := range sr.val {
			out.Events = append(out.Events, shieldEventDTO{
				At:      e.at,
				Source:  e.source,
				What:    e.what,
				Blocker: e.blocker(),
				Rule:    e.rule,
				Ray:     e.ray,
				IP:      e.ip,
				ASN:     e.asn,
				Country: e.country,
				Method:  e.method,
				Host:    e.host,
				Path:    e.path,
				Agent:   e.agent,
				Count:   e.count,
			})
		}
	}
	return out
}
