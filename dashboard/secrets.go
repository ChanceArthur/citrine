package main

import (
	"fmt"
	"strings"
)

type secretKey struct {
	name string
	set  bool
}

type secretGroup struct {
	note string
	keys []secretKey
}

func parseSecrets(b []byte) []secretGroup {
	var out []secretGroup
	for _, l := range lines(b) {
		kind, rest, _ := strings.Cut(l, " ")
		switch kind {
		case "G":
			out = append(out, secretGroup{note: clean(rest)})
		case "K":
			if len(out) == 0 {
				out = append(out, secretGroup{})
			}
			name, state, _ := strings.Cut(rest, " ")
			last := &out[len(out)-1]
			last.keys = append(last.keys, secretKey{name: name, set: state == "set"})
		}
	}
	return out
}

func secretIsSet(groups []secretGroup, name string) bool {
	for _, g := range groups {
		for _, k := range g.keys {
			if k.name == name {
				return k.set
			}
		}
	}
	return false
}

func secretCounts(groups []secretGroup) (set, empty int) {
	for _, g := range groups {
		for _, k := range g.keys {
			if k.set {
				set++
			} else {
				empty++
			}
		}
	}
	return set, empty
}

func noNewline(s string) error {
	if strings.ContainsAny(s, "\r\n") {
		return fmt.Errorf("use a single line")
	}
	return nil
}

func secretLine(name, v string) string {
	if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
		v = `"` + v + `"`
	} else if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
		v = `'` + v + `'`
	}
	return name + "=" + v + "\n"
}

func secretBlock(groups []secretGroup, vals map[string]*string) string {
	var b strings.Builder
	for _, g := range groups {
		for _, k := range g.keys {
			p := vals[k.name]
			if p == nil {
				continue
			}
			if v := strings.TrimSpace(*p); v != "" {
				b.WriteString(secretLine(k.name, v))
			}
		}
	}
	return b.String()
}
