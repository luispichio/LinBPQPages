package web

import (
	"bytes"
	"embed"
	"html/template"
	"io/fs"
	"net/http"
	"path"
	"time"
)

// Los archivos estáticos se embeben en el binario del backend.
//
//go:embed index.html static
var staticFiles embed.FS

func Handler(version string) http.Handler {
	content, err := fs.Sub(staticFiles, "static")
	if err != nil {
		panic(err)
	}
	index := template.Must(template.ParseFS(staticFiles, "index.html"))
	var page bytes.Buffer
	if err := index.Execute(&page, version); err != nil {
		panic(err)
	}
	html := page.Bytes()

	server := http.FileServer(http.FS(content))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch path.Clean(r.URL.Path) {
		case "/":
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(html))
			return
		case "/manifest.webmanifest":
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		server.ServeHTTP(w, r)
	})
}
