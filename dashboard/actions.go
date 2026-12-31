package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	unitNameRe  = regexp.MustCompile(`^([a-zA-Z0-9@_.:][a-zA-Z0-9@_.:-]*\.(service|timer|socket|target|mount)|-\.mount)$`)
	secretKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)
	appImageRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9./_:@-]*$`)
	appDigestRe = regexp.MustCompile(`@sha256:[0-9a-f]{64}$`)
	envFileRe   = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*$`)
)

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	return decodeJSONLimit(w, r, dst, 1<<20)
}

func decodeJSONLimit(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) bool {
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(15 * time.Second))
	defer func() { _ = rc.SetReadDeadline(time.Time{}) }()
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return false
	}
	return true
}

func (s *server) requireSudo(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	if s.hub.sudoState() == sudoFree {
		return nil, true
	}
	pw, ok, _ := s.auth.getPassword(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error": "sudo password required",
			"code":  "sudo_required",
		})
		return nil, false
	}
	return pw, true
}

func (s *server) launchAction(w http.ResponseWriter, r *http.Request, sp spec) {
	var pw []byte
	var tok string
	if sp.root {
		var ok bool
		pw, ok = s.requireSudo(w, r)
		if !ok {
			return
		}
		tok = s.auth.token(r)
	}
	t, err := s.hub.startTask(sp, pw, func() { s.auth.clearSudoOrInvalidate(tok) })
	if err != nil {
		clear(pw)
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"task": t.snapshot()})
}

func (s *server) handleSudoStatus(w http.ResponseWriter, r *http.Request) {
	st := s.hub.sudoState()
	switch st {
	case sudoFree:
		writeJSON(w, http.StatusOK, map[string]any{"mode": "free", "unlocked": true, "authenticated": true})
	case sudoAbsent:
		writeJSON(w, http.StatusOK, map[string]any{"mode": "absent", "unlocked": false, "authenticated": false})
	case sudoUnknown:
		writeJSON(w, http.StatusOK, map[string]any{"mode": "unknown", "unlocked": false, "authenticated": false})
	default:
		authed, sessExp, sudoOK, sudoExp := s.auth.peekFull(r)
		rpID, _, pkSupported := s.webAuthnContext(r)
		res := map[string]any{
			"mode":              "asks",
			"unlocked":          sudoOK,
			"authenticated":     authed,
			"passkeySupported":  pkSupported,
			"passkeysAvailable": pkSupported && s.passkeys.hasForRPID(rpID),
		}
		if sudoOK {
			res["expiresAt"] = sudoExp
		}
		if authed {
			res["sessionExpiresAt"] = sessExp
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func (s *server) handleSudoUnlock(w http.ResponseWriter, r *http.Request) {
	switch s.hub.sudoState() {
	case sudoFree:
		writeJSON(w, http.StatusOK, map[string]any{"unlocked": true, "authenticated": true})
		return
	case sudoAbsent:
		writeError(w, http.StatusForbidden, "sudo is unavailable on this host")
		return
	case sudoUnknown:
		writeError(w, http.StatusServiceUnavailable, "sudo status unavailable")
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if !decodeJSONLimit(w, r, &req, 4096) {
		return
	}
	pw := []byte(req.Password)
	req.Password = ""
	defer clear(pw)

	if len(pw) > maxPasswordBytes {
		writeError(w, http.StatusBadRequest, "password too long")
		return
	}
	sudoExp, sessExp, err := s.auth.unlock(w, r, pw)
	if err != nil {
		var rle rateLimitError
		if errors.As(err, &rle) {
			w.Header().Set("Retry-After", strconv.Itoa(rle.retryAfterSeconds()))
			writeError(w, http.StatusTooManyRequests, rle.Error())
			return
		}
		writeError(w, http.StatusUnauthorized, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"unlocked":         true,
		"authenticated":    true,
		"expiresAt":        sudoExp,
		"sessionExpiresAt": sessExp,
	})
}

func (s *server) handleSudoLock(w http.ResponseWriter, r *http.Request) {
	s.auth.lock(w, r)
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": false, "authenticated": false})
}

func (s *server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	now := s.now()
	s.refreshMu.Lock()
	if !s.lastRefresh.IsZero() && now.Sub(s.lastRefresh) < refreshCooldown {
		wait := refreshCooldown - now.Sub(s.lastRefresh)
		s.refreshMu.Unlock()
		secs := max(1, int(math.Ceil(wait.Seconds())))
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, "refresh rate limit exceeded")
		return
	}
	s.lastRefresh = now
	s.refreshMu.Unlock()

	var req struct {
		Tab    string `json:"tab"`
		Window string `json:"window"`
		Bots   bool   `json:"bots"`
	}
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(15 * time.Second))
	defer func() { _ = rc.SetReadDeadline(time.Time{}) }()
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req)
	s.hub.refresh(req.Tab, req.Window, req.Bots)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *server) handleContainerAction(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name   string `json:"name"`
		Action string `json:"action"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}

	s.hub.mu.RLock()
	var ct container
	found := false
	for _, c := range s.hub.containersLocked() {
		if c.q.name == req.Name {
			ct, found = c, true
			break
		}
	}
	var buildName, prevTag string
	var ours, hasPrev bool
	if found {
		buildName = s.hub.containerBuiltLocked(ct)
		ours = s.hub.containerOursLocked(ct)
		prevTag = s.hub.containerPreviousLocked(ct)
		hasPrev = hasTag(s.hub.s.images.val, prevTag)
	}
	s.hub.mu.RUnlock()

	if !found {
		writeError(w, http.StatusNotFound, "unknown container")
		return
	}
	name, unitName := ct.q.name, ct.q.unit
	appName := strings.TrimSuffix(unitName, ".service")

	switch req.Action {
	case "restart":
		s.launchAction(w, r, spec{
			key: "restart:" + unitName, title: "Restart " + name, user: true,
			argv: systemctl(true, "restart", "--", unitName), unit: unitName,
			done: name + " restarted", after: []kind{kContainers, kStats},
		})
	case "stop":
		s.launchAction(w, r, spec{
			key: "stop:" + unitName, title: "Stop " + name, user: true,
			argv: systemctl(true, "stop", "--", unitName), unit: unitName,
			done: name + " stopped", after: []kind{kContainers, kStats},
		})
	case "start":
		s.launchAction(w, r, spec{
			key: "start:" + unitName, title: "Start " + name, user: true,
			argv: systemctl(true, "start", "--", unitName), unit: unitName,
			done: name + " started", after: []kind{kContainers, kStats},
		})
	case "pull":
		if buildName != "" {
			s.launchAction(w, r, spec{
				key: "start:citrine-site.service", title: "Sync the site", root: true,
				argv: systemctl(false, "start", "--", "citrine-site.service"), unit: "citrine-site.service",
				done: "Site synced", after: []kind{kContainers, kImages},
			})
			return
		}
		if ours {
			argv, unit := transient("deploy-"+appName, "Deploy "+name, true, "/usr/bin/deploy", appName)
			s.launchAction(w, r, spec{
				key: "pull:" + unitName, title: "Deploy " + name, user: true, argv: argv, unit: unit,
				done: name + " deployed", after: []kind{kContainers, kImages, kPending},
			})
			return
		}
		argv, unit := transient("pull-"+appName, "Pull "+name, true,
			"/bin/sh", "-c", `/usr/bin/podman pull -- "$1" && /usr/bin/systemctl --user restart -- "$2"`, "_", ct.q.image, unitName)
		s.launchAction(w, r, spec{
			key: "pull:" + unitName, title: "Pull " + name, user: true, argv: argv, unit: unit,
			done: name + " pulled", after: []kind{kContainers, kImages, kPending},
		})
	case "rollback":
		if !ours || !hasPrev {
			writeError(w, http.StatusBadRequest, "no previous image to roll back to")
			return
		}
		latest := strings.TrimSuffix(prevTag, ":previous") + ":latest"
		argv, unit := transient("rollback-"+appName, "Roll back "+name, true,
			"/bin/sh", "-c", `/usr/bin/podman tag -- "$1" "$2" && /usr/bin/systemctl --user restart -- "$3"`, "_", prevTag, latest, unitName)
		s.launchAction(w, r, spec{
			key: "rollback:" + unitName, title: "Roll back " + name, user: true, argv: argv, unit: unit,
			done: name + " rolled back", after: []kind{kContainers, kImages},
		})
	default:
		writeError(w, http.StatusBadRequest, "unknown container action")
	}
}

func (s *server) handleContainersUpdateAll(w http.ResponseWriter, r *http.Request) {
	s.launchAction(w, r, spec{
		key: "auto-update", title: "Update containers", user: true,
		argv: systemctl(true, "start", "--", "podman-auto-update.service"), unit: "podman-auto-update.service",
		done: "Containers updated", after: []kind{kContainers, kImages, kPending},
	})
}

func (s *server) handleContainersCheck(w http.ResponseWriter, r *http.Request) {
	s.hub.mu.Lock()
	if s.hub.meta[kPending].busy {
		s.hub.mu.Unlock()
		writeError(w, http.StatusConflict, "container update check is already running")
		return
	}
	s.hub.meta[kPending].busy = true
	s.hub.meta[kPending].gen++
	gen := s.hub.meta[kPending].gen
	dir := s.hub.cfg.quadlets()
	s.hub.mu.Unlock()
	s.hub.broadcastState()

	pending, err := s.pendingRunner(r.Context(), dir)

	s.hub.mu.Lock()
	if s.hub.meta[kPending].gen == gen {
		s.hub.meta[kPending].busy = false
		if r.Context().Err() == nil {
			s.hub.s.pending.set(pending, err)
			s.hub.meta[kPending].at = time.Now()
		}
	}
	var waiting []string
	if err == nil && r.Context().Err() == nil {
		for _, ct := range s.hub.containersLocked() {
			if ct.pending == "pending" {
				waiting = append(waiting, ct.q.name)
			}
		}
	}
	s.hub.mu.Unlock()
	s.hub.broadcastState()

	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"waiting": waiting})
}

func isDigestPinned(ref string) bool {
	return appImageRe.MatchString(ref) && appDigestRe.MatchString(ref)
}

func normalizeImageRepo(ref string) string {
	r, _, _ := strings.Cut(ref, "@")
	if i := strings.LastIndex(r, ":"); i > strings.LastIndex(r, "/") {
		r = r[:i]
	}
	parts := strings.Split(r, "/")
	if len(parts) == 1 {
		return "docker.io/library/" + parts[0]
	}
	if !strings.ContainsAny(parts[0], ".:") && parts[0] != "localhost" {
		return "docker.io/" + r
	}
	if parts[0] == "index.docker.io" {
		parts[0] = "docker.io"
		return strings.Join(parts, "/")
	}
	return r
}

func validateAppJoin(join string) error {
	if join == "" {
		return nil
	}
	for part := range strings.SplitSeq(join, ",") {
		if !appNameRe.MatchString(part) {
			return fmt.Errorf("invalid container name: %s", part)
		}
	}
	return nil
}

func validateAppEnv(envs string) error {
	if envs == "" {
		return nil
	}
	for part := range strings.SplitSeq(envs, ",") {
		if !envFileRe.MatchString(part) || strings.Contains(part, "..") {
			return fmt.Errorf("invalid env file name: %s", part)
		}
	}
	return nil
}

func parseAppPreview(raw []byte, image, join, envs string) (name, resolved, summary, units string) {
	head, tail, _ := strings.Cut(string(raw), "\n\n")
	headLines := strings.Split(head, "\n")
	for i, l := range headLines {
		cl := clean(l)
		headLines[i] = cl
		if i == 0 {
			if n, _, ok := strings.Cut(cl, ", from "); ok {
				name = strings.TrimSpace(n)
			}
		}
		trimmed := strings.TrimSpace(cl)
		if rest, ok := strings.CutPrefix(trimmed, "resolved:"); ok {
			resolved = strings.TrimSpace(rest)
		} else if rest, ok := strings.CutPrefix(trimmed, "resolved "); ok {
			resolved = strings.TrimSpace(rest)
		}
	}
	if resolved == "" && isDigestPinned(image) {
		resolved = image
	}
	summary = strings.Join(headLines, "\n")
	if join != "" {
		summary += "\n  joins:         " + clean(join) + ", which restart"
	}
	if envs != "" {
		summary += "\n  env files:     " + clean(envs)
	}
	if tail != "" {
		unitLines := strings.Split(tail, "\n")
		for i, l := range unitLines {
			unitLines[i] = clean(l)
		}
		units = strings.Join(unitLines, "\n")
	}
	return name, resolved, summary, units
}

func (s *server) handleAppPreview(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Line string `json:"line"`
	}
	if !decodeJSONLimit(w, r, &req, 4096) {
		return
	}
	image, join, envs, err := parseAppLine(req.Line)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !appImageRe.MatchString(image) {
		writeError(w, http.StatusBadRequest, "invalid image reference")
		return
	}
	if err := validateAppJoin(join); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := validateAppEnv(envs); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	select {
	case s.previewSem <- struct{}{}:
		defer func() { <-s.previewSem }()
	default:
		writeError(w, http.StatusConflict, "an app preview is already running")
		return
	}

	out, truncated, err := s.appShow(r.Context(), image)
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, errText(err))
		return
	}
	if truncated {
		writeError(w, http.StatusBadRequest, "app preview output exceeded limit")
		return
	}

	name, resolved, summary, units := parseAppPreview(out, image, join, envs)
	writeJSON(w, http.StatusOK, map[string]any{
		"name":     name,
		"image":    image,
		"resolved": resolved,
		"join":     join,
		"env":      envs,
		"summary":  summary,
		"units":    units,
	})
}

func (s *server) handleAppInstall(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Image    string `json:"image"`
		Resolved string `json:"resolved"`
		Join     string `json:"join"`
		Env      string `json:"env"`
	}
	if !decodeJSONLimit(w, r, &req, 4096) {
		return
	}
	image := strings.TrimSpace(req.Image)
	resolved := strings.TrimSpace(req.Resolved)
	join := strings.TrimSpace(req.Join)
	envs := strings.TrimSpace(req.Env)

	if image != "" && !appImageRe.MatchString(image) {
		writeError(w, http.StatusBadRequest, "invalid image reference")
		return
	}
	if resolved != "" && !appImageRe.MatchString(resolved) {
		writeError(w, http.StatusBadRequest, "invalid resolved image reference")
		return
	}
	target := resolved
	if target == "" && isDigestPinned(image) {
		target = image
	}
	if !isDigestPinned(target) {
		writeError(w, http.StatusBadRequest, "app install requires a digest-pinned image reference")
		return
	}
	if image != "" && resolved != "" && normalizeImageRepo(image) != normalizeImageRepo(resolved) {
		writeError(w, http.StatusBadRequest, "resolved image does not match requested repository")
		return
	}
	if err := validateAppJoin(join); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := validateAppEnv(envs); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	args := []string{sysBin("citrine-app"), "install", target}
	if join != "" {
		args = append(args, "--join", join)
	}
	if envs != "" {
		args = append(args, "--env", envs)
	}
	args = append(args, "--yes")
	argv, unit := transient("app-install", "Install an app", false, args...)
	s.launchAction(w, r, spec{
		key: "app-install", title: "Install " + target, root: true, argv: argv, unit: unit,
		done: "App installed", after: []kind{kContainers, kServe},
	})
}

func (s *server) handleAppRemove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	s.hub.mu.RLock()
	var found *installedApp
	for _, ia := range s.hub.s.pods.val.apps {
		if ia.name == req.Name {
			cp := ia
			found = &cp
			break
		}
	}
	s.hub.mu.RUnlock()
	if found == nil {
		writeError(w, http.StatusNotFound, "unknown installed app")
		return
	}
	argv, unit := transient("app-remove-"+found.name, "Remove "+found.name, false,
		sysBin("citrine-app"), "remove", found.name)
	s.launchAction(w, r, spec{
		key: "app-remove:" + found.name, title: "Remove " + found.name, root: true, argv: argv, unit: unit,
		done: found.name + " removed", after: []kind{kContainers, kImages, kStats, kPending, kServe},
	})
}

func (s *server) handleServiceAction(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Unit   string `json:"unit"`
		User   bool   `json:"user"`
		Action string `json:"action"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if !unitNameRe.MatchString(req.Unit) {
		writeError(w, http.StatusBadRequest, "invalid unit name")
		return
	}
	switch req.Action {
	case "start", "restart", "stop":
	default:
		writeError(w, http.StatusBadRequest, "invalid action")
		return
	}

	s.hub.mu.RLock()
	known := false
	target := req.Unit
	if u, ok := s.hub.s.units.val.units[req.Unit]; ok && !req.User {
		known = true
		if strings.HasSuffix(u.id, ".timer") && u.triggers != "" {
			target = u.triggers
		}
	}
	if u, ok := s.hub.s.userUnits.val.units[req.Unit]; ok && req.User {
		known = true
		if strings.HasSuffix(u.id, ".timer") && u.triggers != "" {
			target = u.triggers
		}
	}
	for _, f := range s.hub.s.failed.val {
		if f.name == req.Unit && f.user == req.User {
			known = true
		}
	}
	s.hub.mu.RUnlock()

	if !known {
		writeError(w, http.StatusNotFound, "unknown service unit")
		return
	}
	if !unitNameRe.MatchString(target) {
		writeError(w, http.StatusBadRequest, "invalid target unit name")
		return
	}
	label := baseName(target)
	title := strings.ToUpper(req.Action[:1]) + req.Action[1:] + " " + label
	s.launchAction(w, r, spec{
		key:   req.Action + ":" + target,
		title: title,
		user:  req.User,
		root:  !req.User,
		argv:  systemctl(req.User, req.Action, "--", target),
		unit:  target,
		after: []kind{kUnits, kUserUnits, kFailed},
		delay: target == "citrine-dashboard.service",
	})
}

func (s *server) handleStorageScrub(w http.ResponseWriter, r *http.Request) {
	s.launchAction(w, r, spec{
		key: "scrub", title: "Scrub the pool", root: true,
		argv: systemctl(false, "start", "--", "citrine-scrub.service"), unit: "citrine-scrub.service",
		done: "Scrub finished", after: []kind{kScrub, kPool},
	})
}

func (s *server) handleStorageHeal(w http.ResponseWriter, r *http.Request) {
	s.launchAction(w, r, spec{
		key: "heal", title: "Heal the pool", root: true,
		argv: systemctl(false, "start", "--", "citrine-pool-heal.service"), unit: "citrine-pool-heal.service",
		done: "Pool checked", after: []kind{kPool},
	})
}

func (s *server) handleStorageAdopt(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Disk    string `json:"disk"`
		Confirm string `json:"confirm"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Confirm) != req.Disk || req.Disk == "" {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("type %s to go ahead", req.Disk))
		return
	}
	s.hub.mu.RLock()
	var found *disk
	for _, d := range s.hub.s.disks.val {
		if d.name == req.Disk && d.adoptable() {
			cp := d
			found = &cp
			break
		}
	}
	s.hub.mu.RUnlock()
	if found == nil {
		writeError(w, http.StatusBadRequest, "disk is not adoptable")
		return
	}
	argv, unit := transient("adopt-"+found.name, "Adopt "+found.name, false, libexec+"/usb-adopt", found.name, "force")
	s.launchAction(w, r, spec{
		key: "adopt", title: "Adopt " + found.name, root: true, argv: argv, unit: unit,
		done: found.name + " joined the pool", after: []kind{kPool, kDisks},
	})
}

func (s *server) handleBackupsRun(w http.ResponseWriter, r *http.Request) {
	s.launchAction(w, r, spec{
		key: "backup", title: "Back up to R2", root: true,
		argv: systemctl(false, "start", "--", "citrine-backup.service"), unit: "citrine-backup.service",
		done: "Backed up to R2", after: []kind{kSnapshots},
	})
}

func (s *server) handleBackupsRestore(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Source  string `json:"source"`
		Confirm string `json:"confirm"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Confirm) != "restore" {
		writeError(w, http.StatusBadRequest, "type restore to go ahead")
		return
	}
	if req.Source != "r2" && req.Source != "drive" {
		writeError(w, http.StatusBadRequest, "source must be r2 or drive")
		return
	}
	unit := "dashboard-restore-db-" + time.Now().Format("20060102150405") + ".service"
	argv := []string{sysBin("systemd-run"), "--wait", "--quiet", "--collect", "--unit=" + unit,
		"--description=Restore the databases (dashboard)", "--property=StandardInputText=yes", "--",
		libexec + "/restore-db", req.Source}
	s.launchAction(w, r, spec{
		key: "restore-db", title: "Restore the databases", root: true, argv: argv, unit: unit,
		done: "Databases restored", after: []kind{kContainers},
	})
}

func (s *server) handleSystemUpdate(w http.ResponseWriter, r *http.Request) {
	argv, unit := transient("os-update", "Update Citrine", false, sysBin("rpm-ostree"), "upgrade")
	s.launchAction(w, r, spec{
		key: "os", title: "Update Citrine", root: true, argv: argv, unit: unit,
		done: "Citrine staged", after: []kind{kOstree},
	})
}

func (s *server) handleSystemCheck(w http.ResponseWriter, r *http.Request) {
	argv, unit := transient("os-check", "Check for a new Citrine", false, "/bin/sh", "-c", "/usr/bin/rpm-ostree upgrade --check || [ $? -eq 77 ]")
	s.launchAction(w, r, spec{
		key: "os", title: "Check for a new Citrine", root: true, argv: argv, unit: unit,
		done: "Checked for a new Citrine", after: []kind{kOstree},
	})
}

func (s *server) handleSystemVersions(w http.ResponseWriter, r *http.Request) {
	s.hub.mu.RLock()
	repo := s.hub.cfg.repo()
	cached := s.hub.s.versions
	booted, _ := s.hub.s.ostree.val.booted()
	s.hub.mu.RUnlock()

	tags := cached.val
	if !cached.ok || time.Since(cached.at) > 5*time.Minute {
		s.versionsMu.Lock()
		s.hub.mu.RLock()
		cached = s.hub.s.versions
		s.hub.mu.RUnlock()
		if cached.ok && time.Since(cached.at) <= 5*time.Minute {
			tags = cached.val
			s.versionsMu.Unlock()
		} else {
			call := s.versionsFlight
			owner := false
			if call == nil {
				call = &versionsCall{done: make(chan struct{})}
				s.versionsFlight = call
				owner = true
			}
			s.versionsMu.Unlock()

			if owner {
				go func() {
					v, err := s.versionsRunner(context.Background(), repo)
					s.hub.mu.Lock()
					s.hub.s.versions.set(v, err)
					s.hub.mu.Unlock()
					s.versionsMu.Lock()
					call.tags, call.err = v, err
					s.versionsFlight = nil
					close(call.done)
					s.versionsMu.Unlock()
				}()
			}

			select {
			case <-call.done:
				if call.err != nil {
					writeError(w, http.StatusBadGateway, errText(call.err))
					return
				}
				tags = call.tags
			case <-r.Context().Done():
				return
			}
		}
	}
	if len(tags) > 30 {
		tags = tags[:30]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"currentTag":     booted.tag(),
		"runningVersion": booted.citrine.version,
		"tags":           tags,
	})
}

func (s *server) handleSystemRebase(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Tag string `json:"tag"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	tag := strings.TrimSpace(req.Tag)
	if tag != "latest" && !versionRe.MatchString(tag) {
		writeError(w, http.StatusBadRequest, "invalid version tag")
		return
	}
	s.hub.mu.RLock()
	repo := s.hub.cfg.repo()
	s.hub.mu.RUnlock()
	ref := "ostree-image-signed:docker://" + repo + ":" + tag
	argv, unit := transient("os-rebase", "Rebase Citrine", false, sysBin("rpm-ostree"), "rebase", ref)
	s.launchAction(w, r, spec{
		key: "os", title: "Rebase onto " + tag, root: true, argv: argv, unit: unit,
		done: "Staged " + tag + " — reboot to use it", after: []kind{kOstree},
	})
}

func (s *server) handleSystemRollback(w http.ResponseWriter, r *http.Request) {
	s.hub.mu.RLock()
	_, ok := s.hub.s.ostree.val.rollback()
	s.hub.mu.RUnlock()
	if !ok {
		writeError(w, http.StatusBadRequest, "there's no other deployment to roll back to")
		return
	}
	argv, unit := transient("os-rollback", "Roll Citrine back", false, sysBin("rpm-ostree"), "rollback")
	s.launchAction(w, r, spec{
		key: "os", title: "Roll Citrine back", root: true, argv: argv, unit: unit,
		done: "Rolled back — reboot to use it", after: []kind{kOstree},
	})
}

func (s *server) handleSystemReboot(w http.ResponseWriter, r *http.Request) {
	s.launchAction(w, r, spec{
		key: "power", title: "Reboot", root: true, argv: systemctl(false, "reboot"), delay: true,
	})
}

func (s *server) handleSystemPoweroff(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Confirm string `json:"confirm"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Confirm) != "off" {
		writeError(w, http.StatusBadRequest, "type off to go ahead")
		return
	}
	s.launchAction(w, r, spec{
		key: "power", title: "Power off", root: true, argv: systemctl(false, "poweroff"), delay: true,
	})
}

func (s *server) handleSystemFirstBoot(w http.ResponseWriter, r *http.Request) {
	argv, unit := transient("first-boot", "First boot", false,
		"/bin/sh", "-c", `/usr/bin/touch -- "$1" && /usr/bin/rm -f -- "$2" && /usr/bin/systemctl restart -- citrine-first-boot.service`, "_", setupTag, firstBootTag)
	s.launchAction(w, r, spec{
		key: "first-boot", title: "First boot", root: true,
		argv: argv, unit: unit, done: "First boot finished", after: []kind{kTailnet, kServe, kContainers},
	})
}

type secretKeyDTO struct {
	Name string `json:"name"`
	Set  bool   `json:"set"`
}

type secretGroupDTO struct {
	Note string         `json:"note"`
	Keys []secretKeyDTO `json:"keys"`
}

func (s *server) invalidateSecretsCache() {
	s.secretsMu.Lock()
	s.secretsGen++
	s.secretsValid = false
	s.secretsCache = nil
	s.secretsAt = time.Time{}
	s.secretsMu.Unlock()
}

func (s *server) handleSecretsList(w http.ResponseWriter, r *http.Request) {
	now := s.now()
	s.secretsMu.Lock()
	if s.secretsValid && now.Sub(s.secretsAt) < secretsCacheTTL {
		res := slices.Clone(s.secretsCache)
		s.secretsMu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"groups": res})
		return
	}
	call := s.secretsFlight
	owner := false
	startGen := s.secretsGen
	if call == nil {
		call = &secretsCall{done: make(chan struct{})}
		s.secretsFlight = call
		owner = true
	}
	s.secretsMu.Unlock()

	if owner {
		go func() {
			out, err := s.secretsRunner(context.Background())
			var res []secretGroupDTO
			if err == nil {
				groups := parseSecrets(out)
				res = make([]secretGroupDTO, 0, len(groups))
				for _, g := range groups {
					keys := make([]secretKeyDTO, 0, len(g.keys))
					for _, k := range g.keys {
						keys = append(keys, secretKeyDTO{Name: k.name, Set: k.set})
					}
					res = append(res, secretGroupDTO{Note: g.note, Keys: keys})
				}
			}
			s.secretsMu.Lock()
			call.groups, call.err = res, err
			if err == nil && s.secretsGen == startGen {
				s.secretsCache = res
				s.secretsAt = s.now()
				s.secretsValid = true
			}
			s.secretsFlight = nil
			close(call.done)
			s.secretsMu.Unlock()
		}()
	}

	select {
	case <-call.done:
		if call.err != nil {
			writeError(w, http.StatusInternalServerError, errText(call.err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"groups": call.groups})
	case <-r.Context().Done():
		return
	}
}

func (s *server) handleSecretsSet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Block  string            `json:"block"`
		Values map[string]string `json:"values"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	var b strings.Builder
	if strings.TrimSpace(req.Block) != "" {
		b.WriteString(req.Block)
		if !strings.HasSuffix(req.Block, "\n") {
			b.WriteByte('\n')
		}
	} else {
		names := make([]string, 0, len(req.Values))
		for k := range req.Values {
			names = append(names, k)
		}
		sort.Strings(names)
		for _, k := range names {
			if !secretKeyRe.MatchString(k) {
				writeError(w, http.StatusBadRequest, "invalid secret name: "+k)
				return
			}
			v := strings.TrimSpace(req.Values[k])
			if v == "" {
				continue
			}
			if err := noNewline(v); err != nil {
				writeError(w, http.StatusBadRequest, k+": "+err.Error())
				return
			}
			b.WriteString(secretLine(k, v))
		}
	}
	if strings.TrimSpace(b.String()) == "" {
		writeError(w, http.StatusBadRequest, "no secrets provided")
		return
	}
	s.invalidateSecretsCache()
	s.launchAction(w, r, spec{
		key: "secrets", title: "Save secrets", root: true, stdin: b.String(),
		argv: []string{libexec + "/secrets", "set"},
		done: "Secrets saved and applied", after: []kind{kContainers, kTraffic, kStops, kVisits, kZone, kSnapshots},
	})
}

func (s *server) handleSecretsUnset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if !secretKeyRe.MatchString(req.Name) {
		writeError(w, http.StatusBadRequest, "invalid secret name")
		return
	}
	s.invalidateSecretsCache()
	argv, unit := transient("secrets-unset", "Remove "+req.Name, false, libexec+"/secrets", "unset", req.Name)
	s.launchAction(w, r, spec{
		key: "secrets", title: "Remove " + req.Name, root: true,
		argv: argv, unit: unit,
		done: "Removed " + req.Name, after: []kind{kContainers, kTraffic, kStops, kVisits, kZone, kSnapshots},
	})
}

type logSourceDTO struct {
	Label string `json:"label"`
	Unit  string `json:"unit"`
	User  bool   `json:"user"`
}

func (s *server) handleLogsSources(w http.ResponseWriter, r *http.Request) {
	s.hub.mu.RLock()
	defer s.hub.mu.RUnlock()

	out := []logSourceDTO{
		{Label: "Everything", Unit: ""},
		{Label: "Mine", Unit: "", User: true},
	}
	seen := map[string]bool{}
	add := func(src logSourceDTO) {
		k := src.Unit + map[bool]string{true: "@user"}[src.User]
		if src.Unit != "" && seen[k] {
			return
		}
		seen[k] = true
		out = append(out, src)
	}
	var own []string
	for _, n := range s.hub.s.units.val.names {
		if strings.HasPrefix(n, "citrine-") && strings.HasSuffix(n, ".service") {
			own = append(own, n)
		}
	}
	sort.Strings(own)
	for _, n := range own {
		add(logSourceDTO{Label: baseName(n), Unit: n})
	}
	for _, q := range s.hub.s.pods.val.quadlets {
		add(logSourceDTO{Label: q.name, Unit: q.unit, User: true})
	}
	for _, n := range []string{"citrine-dashboard.service", "citrine-visits.service", "rpm-ostreed-automatic.service", "podman-auto-update.service", "tailscaled.service", "smb.service", "sshd.service"} {
		user := n == "podman-auto-update.service" || n == "citrine-dashboard.service" || n == "citrine-visits.service"
		add(logSourceDTO{Label: baseName(n), Unit: n, User: user})
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": out})
}
