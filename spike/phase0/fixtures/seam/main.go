package main

import (
	"html/template"
	"os"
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

func main() {
	page := template.Must(template.ParseFiles("page.gotmpl"))
	data := PageData{
		Title:  "Seam fixture",
		User:   User{Name: "Ada", Email: "ada@example.com", Role: "admin"},
		Items:  []Item{{Title: "One", Done: true}, {Title: "Two"}},
		Active: true,
		Color:  "red",
		Extra:  "highlight",
		URL:    "https://example.com",
	}
	if err := page.Execute(os.Stdout, data); err != nil {
		panic(err)
	}

	other := template.Must(template.ParseFiles("page.gohtml"))
	if err := other.Execute(os.Stdout, data); err != nil {
		panic(err)
	}
}
