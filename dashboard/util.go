package main

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/x/ansi"
)

type level int

const (
	lvNone level = iota
	lvOK
	lvInfo
	lvWarn
	lvBad
)

func (l level) String() string {
	switch l {
	case lvOK:
		return "ok"
	case lvInfo:
		return "info"
	case lvWarn:
		return "warn"
	case lvBad:
		return "bad"
	}
	return "none"
}

func worst(ls ...level) level {
	w := lvNone
	for _, l := range ls {
		w = max(w, l)
	}
	return w
}

type count struct {
	label string
	n     int
}

func size(n uint64) string {
	if n < 1000 {
		return fmt.Sprintf("%d B", n)
	}
	units := []string{"kB", "MB", "GB", "TB", "PB"}
	v := float64(n) / 1000
	i := 0
	for v >= 999.5 && i < len(units)-1 {
		v /= 1000
		i++
	}
	switch {
	case v >= 99.5:
		return fmt.Sprintf("%.0f %s", v, units[i])
	case v >= 9.95:
		return fmt.Sprintf("%.1f %s", v, units[i])
	}
	return fmt.Sprintf("%.2f %s", v, units[i])
}

func pair(used, total uint64) string {
	a, b := size(used), size(total)
	ua, ub := a[strings.LastIndex(a, " ")+1:], b[strings.LastIndex(b, " ")+1:]
	if ua == ub {
		return strings.TrimSuffix(a, " "+ua) + " / " + b
	}
	return a + " / " + b
}

func rate(bytesPerSec float64) string {
	if bytesPerSec < 0 {
		bytesPerSec = 0
	}
	return size(uint64(bytesPerSec)) + "/s"
}

func pct(f float64) string {
	return fmt.Sprintf("%.0f%%", math.Max(0, f*100))
}

func span(d time.Duration) string {
	d = d.Abs()
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 24*time.Hour:
		h := int(d.Hours())
		if m := int(d.Minutes()) % 60; m > 0 && h < 10 {
			return fmt.Sprintf("%dh %dm", h, m)
		}
		return fmt.Sprintf("%dh", h)
	}
	days := int(d.Hours() / 24)
	if h := int(d.Hours()) % 24; h > 0 && days < 10 {
		return fmt.Sprintf("%dd %dh", days, h)
	}
	return fmt.Sprintf("%dd", days)
}

func elapsed(d time.Duration) string {
	d = d.Round(time.Second)
	h, m, s := int(d.Hours()), int(d.Minutes())%60, int(d.Seconds())%60
	if h > 0 {
		return fmt.Sprintf("%d:%02d:%02d", h, m, s)
	}
	return fmt.Sprintf("%d:%02d", m, s)
}

func ago(t time.Time) string {
	if t.IsZero() {
		return "never"
	}
	if time.Since(t) < 10*time.Second {
		return "just now"
	}
	return span(time.Since(t)) + " ago"
}

func sameDay(a, b time.Time) bool {
	ya, ma, da := a.Date()
	yb, mb, db := b.Date()
	return ya == yb && ma == mb && da == db
}

func clock(t time.Time) string {
	if t.IsZero() {
		return "—"
	}
	now := time.Now()
	t = t.Local()
	switch {
	case sameDay(t, now):
		return "today " + t.Format("15:04")
	case sameDay(t, now.AddDate(0, 0, 1)):
		return "tomorrow " + t.Format("15:04")
	case sameDay(t, now.AddDate(0, 0, -1)):
		return "yesterday " + t.Format("15:04")
	case t.Sub(now).Abs() < 6*24*time.Hour:
		return t.Format("Mon 15:04")
	case t.Year() == now.Year():
		return t.Format("Mon 2 Jan")
	}
	return t.Format("2 Jan 2006")
}

func stamp(t time.Time) string {
	if t.IsZero() {
		return "—"
	}
	t = t.Local()
	if t.Year() == time.Now().Year() {
		return t.Format("Mon 2 Jan 15:04")
	}
	return t.Format("2 Jan 2006 15:04")
}

func commas(n int) string {
	s := strconv.Itoa(n)
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	if neg {
		return "-" + s
	}
	return s
}

func plural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return commas(n) + " " + many
}

func clamp(v, lo, hi int) int {
	if hi < lo {
		return lo
	}
	return min(max(v, lo), hi)
}

func clean(s string) string {
	s = ansi.Strip(s)
	s = strings.ReplaceAll(s, "\t", "  ")
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r >= 0x7f && r < 0xa0 {
			return -1
		}
		return r
	}, s)
}

func cleanAll(list []string) []string {
	out := make([]string, len(list))
	for i, s := range list {
		out[i] = clean(s)
	}
	return out
}

func errText(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, errMissing):
		return "unavailable — " + err.Error()
	}
	return clean(err.Error())
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

func share(part, whole float64) float64 {
	if whole <= 0 {
		return 0
	}
	return part / whole
}

func tempLevel(c float64) level {
	switch {
	case c >= 85:
		return lvBad
	case c >= 72:
		return lvWarn
	}
	return lvOK
}

func linkSpeed(mbps int) string {
	if mbps >= 1000 && mbps%1000 == 0 {
		return fmt.Sprintf("%d Gb/s", mbps/1000)
	}
	if mbps >= 1000 {
		return fmt.Sprintf("%.1f Gb/s", float64(mbps)/1000)
	}
	return fmt.Sprintf("%d Mb/s", mbps)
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

func missedSince(tr traffic, v visits) (time.Time, bool) {
	logged := v.lastLogged
	for _, vis := range v.visitors {
		if vis.last.After(logged) {
			logged = vis.last
		}
	}
	return tr.lastServed, !tr.lastServed.IsZero() && tr.lastServed.Sub(logged) > 10*time.Minute
}

func parseAppLine(line string) (image, join, envs string, err error) {
	fs := strings.Fields(line)
	for i := 0; i < len(fs); i++ {
		switch fs[i] {
		case "--join":
			if i+1 >= len(fs) {
				return "", "", "", fmt.Errorf("--join wants containers")
			}
			i++
			join = fs[i]
		case "--env":
			if i+1 >= len(fs) {
				return "", "", "", fmt.Errorf("--env wants files")
			}
			i++
			envs = fs[i]
		default:
			if strings.HasPrefix(fs[i], "-") {
				return "", "", "", fmt.Errorf("unknown flag %s", fs[i])
			}
			if image != "" {
				return "", "", "", fmt.Errorf("expected one image reference")
			}
			image = fs[i]
		}
	}
	if image == "" {
		return "", "", "", fmt.Errorf("enter an image reference")
	}
	return image, join, envs, nil
}

func agyInstalled() bool {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return false
	}
	st, err := os.Stat(filepath.Join(home, ".local", "bin", "agy"))
	return err == nil && !st.IsDir() && st.Mode()&0o111 != 0
}

func currentUser() string {
	if u := os.Getenv("USER"); u != "" {
		return u
	}
	return fmt.Sprint(os.Geteuid())
}

var timerNames = map[string]string{
	"citrine-backup.timer":        "R2 backup",
	"citrine-scrub.timer":         "pool scrub",
	"citrine-reboot.timer":        "reboot window",
	"citrine-cloudflare.timer":    "Cloudflare deploy",
	"rpm-ostreed-automatic.timer": "OS update",
	"podman-auto-update.timer":    "container updates",
}

func timerName(u unit) string {
	if n, ok := timerNames[u.id]; ok {
		return n
	}
	if u.description != "" {
		return u.description
	}
	return baseName(u.id)
}
