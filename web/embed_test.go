package web

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmbeddedIndexAndTranslationsAreServed(t *testing.T) {
	for _, path := range []string{"/", "/app.js", "/i18n/es.js", "/i18n/en.js"} {
		request := httptest.NewRequest("GET", path, nil)
		response := httptest.NewRecorder()
		Handler().ServeHTTP(response, request)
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

func TestEmbeddedWebAppAssetsAreServed(t *testing.T) {
	handler := Handler()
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
