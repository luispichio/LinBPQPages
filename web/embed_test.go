package web

import (
	"html"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmbeddedIndexAndTranslationsAreServed(t *testing.T) {
	handler := Handler("devel")
	for _, path := range []string{"/", "/app.js", "/i18n/es.js", "/i18n/en.js"} {
		request := httptest.NewRequest("GET", path, nil)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != 200 {
			t.Fatalf("GET %s status=%d", path, response.Code)
		}
		body := response.Body.String()
		if path == "/" && !strings.Contains(body, "LinBPQ Pages") {
			t.Fatalf("embedded index at %s does not identify LinBPQPages", path)
		}
		if strings.TrimSpace(body) == "" {
			t.Fatalf("embedded asset %s is empty", path)
		}
	}
}

func TestEmbeddedIndexShowsBuildVersionAndProjectLinks(t *testing.T) {
	version := "v0.1.1-dev.3+gabc123456789"
	response := httptest.NewRecorder()
	Handler(version).ServeHTTP(response, httptest.NewRequest("GET", "/", nil))
	body := html.UnescapeString(response.Body.String())
	_, footer, found := strings.Cut(body, "<footer")
	if !found {
		t.Fatal("rendered index is missing the footer")
	}
	footer, _, _ = strings.Cut(footer, "</footer>")
	for _, text := range []string{
		"<code>" + version + "</code>",
		"<span>2026</span>",
		`href="https://github.com/luispichio/LinBPQPages"`,
		`href="https://github.com/luispichio/LinBPQPages/blob/main/LICENSE" data-i18n="footer.license">Licencia MIT</a>`,
		`href="https://github.com/luispichio">Luis Pichio</a>`,
		`href="https://qsl.net/lw6dio">LW6DIO</a>`,
	} {
		if !strings.Contains(footer, text) {
			t.Errorf("footer is missing %s", text)
		}
	}
}

func TestEmbeddedWebAppAssetsAreServed(t *testing.T) {
	handler := Handler("devel")
	index := httptest.NewRecorder()
	handler.ServeHTTP(index, httptest.NewRequest("GET", "/", nil))
	for _, link := range []string{
		`rel="manifest" href="manifest.webmanifest"`,
		`rel="apple-touch-icon" href="icons/apple-touch-icon.png"`,
	} {
		if !strings.Contains(index.Body.String(), link) {
			t.Errorf("embedded index is missing %s", link)
		}
	}

	for _, asset := range []struct {
		path        string
		contentType string
	}{
		{"/manifest.webmanifest", "application/manifest+json"},
		{"/icons/icon-192.png", "image/png"},
		{"/icons/icon-512.png", "image/png"},
		{"/icons/icon-maskable-512.png", "image/png"},
		{"/icons/apple-touch-icon.png", "image/png"},
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest("GET", asset.path, nil))
		if response.Code != 200 {
			t.Errorf("GET %s status=%d", asset.path, response.Code)
		} else if got := response.Header().Get("Content-Type"); got != asset.contentType {
			t.Errorf("GET %s Content-Type=%q, want %q", asset.path, got, asset.contentType)
		}
	}
}
