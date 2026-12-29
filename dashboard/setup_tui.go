package main

import (
	"image/color"
	"strings"

	"charm.land/huh/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/exp/charmtone"
)

const secretsPerPage = 5

type colors struct {
	text   color.Color
	soft   color.Color
	muted  color.Color
	faint  color.Color
	dim    color.Color
	edge   color.Color
	raised color.Color
	ink    color.Color
	accent color.Color
	brand  []color.Color
	ok     color.Color
	warn   color.Color
	bad    color.Color
}

type theme struct {
	c    colors
	dark bool
}

func newTheme(dark bool) theme {
	ld := lipgloss.LightDark(dark)
	tone := func(c color.Color) color.Color { return ld(lipgloss.Darken(c, 0.35), c) }
	gold, orange := lipgloss.Color("#F9C23C"), lipgloss.Color("#F57C1F")
	return theme{
		dark: dark,
		c: colors{
			text:   ld(charmtone.Pepper, charmtone.Salt),
			soft:   ld(charmtone.BBQ, charmtone.Sash),
			muted:  ld(charmtone.Char, charmtone.Steep),
			faint:  ld(charmtone.Iron, charmtone.Steam),
			dim:    charmtone.Squid,
			edge:   ld(charmtone.Steep, charmtone.Char),
			raised: ld(charmtone.Sash, charmtone.BBQ),
			ink:    ld(charmtone.Salt, charmtone.Pepper),
			accent: tone(gold),
			brand:  []color.Color{tone(orange), tone(gold)},
			ok:     tone(charmtone.Guac),
			warn:   tone(charmtone.Tang),
			bad:    tone(charmtone.Coral),
		},
	}
}

func paint(c color.Color, s string) string {
	if s == "" {
		return ""
	}
	return lipgloss.NewStyle().Foreground(c).Render(s)
}

func (t theme) soft(s string) string   { return paint(t.c.soft, s) }
func (t theme) dim(s string) string    { return paint(t.c.dim, s) }
func (t theme) accent(s string) string { return paint(t.c.accent, s) }

func (t theme) bold(s string) string {
	return lipgloss.NewStyle().Foreground(t.c.text).Bold(true).Render(s)
}

func (t theme) wordmark() string {
	word := "Citrine"
	blend := lipgloss.Blend1D(len(word), t.c.brand...)
	var b strings.Builder
	for i, r := range word {
		b.WriteString(lipgloss.NewStyle().Foreground(blend[i]).Bold(true).Render(string(r)))
	}
	return b.String()
}

func huhStyles(t theme, danger bool) *huh.Styles {
	s := huh.ThemeBase(t.dark)
	bar := t.c.accent
	if danger {
		bar = t.c.bad
	}
	s.Focused.Base = s.Focused.Base.BorderForeground(bar)
	s.Focused.Title = lipgloss.NewStyle().Foreground(t.c.text).Bold(true)
	s.Focused.Description = lipgloss.NewStyle().Foreground(t.c.faint)
	s.Focused.ErrorIndicator = lipgloss.NewStyle().Foreground(t.c.bad).SetString(" *")
	s.Focused.ErrorMessage = lipgloss.NewStyle().Foreground(t.c.bad)
	s.Focused.SelectSelector = lipgloss.NewStyle().Foreground(t.c.accent).SetString("› ")
	s.Focused.Option = lipgloss.NewStyle().Foreground(t.c.soft)
	s.Focused.SelectedOption = lipgloss.NewStyle().Foreground(t.c.accent)
	s.Focused.NextIndicator = lipgloss.NewStyle().Foreground(t.c.dim).MarginLeft(1).SetString("→")
	s.Focused.PrevIndicator = lipgloss.NewStyle().Foreground(t.c.dim).MarginRight(1).SetString("←")
	s.Focused.TextInput.Cursor = lipgloss.NewStyle().Foreground(t.c.accent)
	s.Focused.TextInput.Placeholder = lipgloss.NewStyle().Foreground(t.c.edge)
	s.Focused.TextInput.Prompt = lipgloss.NewStyle().Foreground(t.c.accent)
	s.Focused.TextInput.Text = lipgloss.NewStyle().Foreground(t.c.text)
	button := lipgloss.NewStyle().Padding(0, 2).MarginRight(1)
	s.Focused.FocusedButton = button.Foreground(t.c.ink).Background(bar).Bold(true)
	s.Focused.BlurredButton = button.Foreground(t.c.muted).Background(t.c.raised)
	s.Blurred = s.Focused
	s.Help.ShortKey = lipgloss.NewStyle().Foreground(t.c.muted)
	s.Help.ShortDesc = lipgloss.NewStyle().Foreground(t.c.dim)
	s.Help.ShortSeparator = lipgloss.NewStyle().Foreground(t.c.edge)
	return s
}

func secretInput(name string, set bool, val *string) *huh.Input {
	placeholder := "empty — leave it to skip"
	if set {
		placeholder = "set — leave it to keep"
	}
	return huh.NewInput().Title(name).Placeholder(placeholder).EchoMode(huh.EchoModePassword).Value(val).Validate(noNewline)
}

func secretPages(groups []secretGroup, vals map[string]*string) []*huh.Group {
	var pages []*huh.Group
	for _, g := range groups {
		for i := 0; i < len(g.keys); i += secretsPerPage {
			var fields []huh.Field
			for _, k := range g.keys[i:min(i+secretsPerPage, len(g.keys))] {
				vals[k.name] = new(string)
				fields = append(fields, secretInput(k.name, k.set, vals[k.name]))
			}
			pages = append(pages, huh.NewGroup(fields...).Description(g.note))
		}
	}
	return pages
}

func secretPaste(val *string) *huh.Text {
	return huh.NewText().Title("Paste your secrets").
		Description("KEY=value lines, as in a .env file. They show as you paste them, and a key left empty is skipped.").
		CharLimit(0).ShowLineNumbers(false).Lines(12).Value(val)
}
