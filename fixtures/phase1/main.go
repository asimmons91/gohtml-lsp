package main

import (
	"html/template"
	"os"
	"strings"
)

type User struct {
	Name  string
	Email string
	Role  string
}

type Item struct {
	Title string
	Done  bool
}

type PageData struct {
	Title  string
	User   User
	Items  []Item
	Active bool
	Color  string
	Extra  string
	URL    string
}

func formatName(first, last string) string {
	return first + " " + last
}

func main() {
	page := template.Must(
		template.New("page").
			Funcs(template.FuncMap{
				"upper":      strings.ToUpper,
				"formatName": formatName,
			}).
			ParseFiles("page.gotmpl", "partials.gotmpl", "extra.tmpl"),
	)
	data := PageData{
		Title:  "Phase 1 fixture",
		User:   User{Name: "Ada", Email: "ada@example.com", Role: "admin"},
		Items:  []Item{{Title: "One", Done: true}, {Title: "Two"}},
		Active: true,
		Color:  "red",
		Extra:  "highlight",
		URL:    "https://example.com",
	}
	if err := page.ExecuteTemplate(os.Stdout, "page.gotmpl", data); err != nil {
		panic(err)
	}

	other := template.Must(template.ParseFiles("page.gohtml"))
	if err := other.Execute(os.Stdout, data); err != nil {
		panic(err)
	}
}
