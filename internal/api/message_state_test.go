package api

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"linbpqpages/internal/bpq"
)

func TestMessageMarksPersistAndFilterBeforePagination(t *testing.T) {
	server, _ := newTestServer(t)
	dir := filepath.Join(t.TempDir(), "state")
	lock := enableTestMessageState(t, server, dir)
	member := bpq.User{Callsign: "MEMBER"}
	other := bpq.User{Callsign: "OTHER"}
	original := messageStateList(t, server, member, "").Messages
	keys := make(map[int64]string)
	for _, message := range original {
		keys[message.Number] = message.MarkKey
	}

	stateRequest(t, server, member, "GET", "/api/messages/2", "", 200)
	if total := messageStateList(t, server, member, "?unread=true").Total; total != len(original) {
		t.Fatalf("a detail GET changed the read history: %d", total)
	}
	stateRequest(t, server, member, "PATCH", "/api/messages/1/state",
		fmt.Sprintf(`{"mark_key":%q,"starred":true}`, keys[1]), 200)
	var updates sync.WaitGroup
	for _, field := range []string{"starred", "read"} {
		updates.Add(1)
		go func() {
			defer updates.Done()
			request := markedRequest(member, "PATCH", "/api/messages/7/state",
				fmt.Sprintf(`{"mark_key":%q,%q:true}`, keys[7], field))
			response := httptest.NewRecorder()
			server.ServeHTTP(response, request)
			if response.Code != 200 {
				t.Errorf("concurrent %s update failed: %s", field, response.Body)
			}
		}()
	}
	updates.Wait()
	stateRequest(t, server, member, "PATCH", "/api/messages/3/state",
		fmt.Sprintf(`{"mark_key":%q,"starred":true}`, keys[7]), 404)
	stateRequest(t, server, member, "PATCH", "/api/messages/1/state",
		fmt.Sprintf(`{"mark_key":%q,"starred":false}`, keys[7]), 409)

	// Simula otra sesión y un proceso que volvió a cargar el estado del disco.
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := NewServer(server.store, time.Hour, nil, nil)
	enableTestMessageState(t, restarted, dir)
	member.Callsign = "member"
	result := messageStateList(t, restarted, member, "?type=B&q=bulletin&starred=true&unread=true&page_size=1")
	if result.Total != 1 || len(result.Messages) != 1 || result.Messages[0].Number != 1 {
		t.Fatalf("combined filters = %+v", result)
	}
	result = messageStateList(t, restarted, member, "?starred=true&page_size=1&page=2")
	if result.Total != 2 || len(result.Messages) != 1 || result.Messages[0].Number != 1 {
		t.Fatalf("second favorites page = %+v", result)
	}
	if total := messageStateList(t, restarted, other, "?starred=true").Total; total != 0 {
		t.Fatalf("another user sees %d favorites", total)
	}
	stateRequest(t, restarted, member, "DELETE", "/api/messages/read-history", "", 200)
	if total := messageStateList(t, restarted, member, "?starred=true&unread=true").Total; total != 2 {
		t.Fatalf("clearing history should retain both stars and clear the read flag; total=%d", total)
	}
}

func TestMessageMarksRejectIndistinguishableRecords(t *testing.T) {
	server, root := newTestServer(t)
	enableTestMessageState(t, server, filepath.Join(t.TempDir(), "state"))
	member := bpq.User{Callsign: "MEMBER"}
	key := messageStateList(t, server, member, "?q=Public+bulletin").Messages[0].MarkKey
	layout := bpq.CurrentLayout()
	data := makeAPIDirmes()
	duplicate := data[5*layout.RecordSize : 6*layout.RecordSize]
	copy(duplicate, data[layout.RecordSize:2*layout.RecordSize])
	binary.LittleEndian.PutUint32(duplicate[layout.Number.Offset:], 5)
	duplicate[layout.Status.Offset] = 'H'
	writeTestIndex(t, filepath.Join(root, "DIRMES.SYS"), data)
	result := messageStateList(t, server, member, "?q=Public+bulletin")
	if result.Total != 1 || result.Messages[0].MarkKey != "" {
		t.Fatalf("an invisible duplicate still makes the identity ambiguous: %+v", result)
	}
	stateRequest(t, server, member, "PATCH", "/api/messages/1/state",
		fmt.Sprintf(`{"mark_key":%q,"starred":true}`, key), 409)
}

func TestMessageMarksSurviveRenumberingAndPruneOnlyConfirmedOrphans(t *testing.T) {
	server, root := newTestServer(t)
	enableTestMessageState(t, server, filepath.Join(t.TempDir(), "state"))
	member := bpq.User{Callsign: "MEMBER"}
	for _, message := range messageStateList(t, server, member, "?type=B").Messages {
		stateRequest(t, server, member, "PATCH", fmt.Sprintf("/api/messages/%d/state", message.Number),
			fmt.Sprintf(`{"mark_key":%q,"starred":true}`, message.MarkKey), 200)
	}
	layout := bpq.CurrentLayout()
	index := filepath.Join(root, "DIRMES.SYS")
	data := makeAPIDirmes()
	// El boletín 1 desaparece; el 7 se renumera y cambia a un estado oculto.
	data[layout.RecordSize+layout.Type.Offset] = 0
	record := data[7*layout.RecordSize:]
	binary.LittleEndian.PutUint32(record[layout.Number.Offset:], 1)
	record[layout.Status.Offset] = 'H'
	writeTestIndex(t, index, data)
	now := time.Now()
	if total := messageStateList(t, server, member, "?starred=true").Total; total != 0 {
		t.Fatalf("deleted or held favorites visible: %d", total)
	}
	if err := server.pruneMessageState(now); err != nil {
		t.Fatal(err)
	}
	if marks, err := server.messageMarks(member); err != nil || len(marks) != 2 {
		t.Fatalf("removed a mark on the first observation: %v, %v", marks, err)
	}
	writeTestIndex(t, index, []byte("incomplete"))
	if err := server.pruneMessageState(now.Add(25 * time.Hour)); err == nil {
		t.Fatal("cleanup accepted the cached index during an incomplete write")
	}
	if marks, err := server.messageMarks(member); err != nil || len(marks) != 2 {
		t.Fatalf("incomplete index changed the marks: %v, %v", marks, err)
	}
	writeTestIndex(t, index, data)
	if err := server.pruneMessageState(now.Add(26 * time.Hour)); err != nil {
		t.Fatal(err)
	}
	if marks, err := server.messageMarks(member); err != nil || len(marks) != 1 {
		t.Fatalf("expected only the still indexed mark: %v, %v", marks, err)
	}
	record[layout.Status.Offset] = 'N'
	writeTestIndex(t, index, data)
	result := messageStateList(t, server, member, "?starred=true")
	if result.Total != 1 || len(result.Messages) != 1 || result.Messages[0].Number != 1 || result.Messages[0].Title != "Processing bulletin" {
		t.Fatalf("favorite did not follow the renumbered message: %+v", result)
	}
}

func TestMessageStateRejectsSharedDirectories(t *testing.T) {
	server, root := newTestServer(t)
	dir := t.TempDir()
	alias := filepath.Join(dir, "bbs")
	if err := os.Symlink(root, alias); err != nil {
		t.Fatal(err)
	}
	if lock, err := server.EnableMessageState(filepath.Join(alias, "state")); err == nil {
		lock.Close()
		t.Fatal("accepted a state path inside LinBPQ via a symlink")
	}
	if _, err := os.Stat(filepath.Join(root, "state")); !os.IsNotExist(err) {
		t.Fatalf("state directory was created inside LinBPQ: %v", err)
	}
	stateDir := filepath.Join(dir, "state")
	enableTestMessageState(t, server, stateDir)
	if lock, err := server.EnableMessageState(stateDir); err == nil {
		lock.Close()
		t.Fatal("two servers can write the same state directory")
	}
}

func enableTestMessageState(t *testing.T, server *Server, dir string) io.Closer {
	t.Helper()
	lock, err := server.EnableMessageState(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { lock.Close() })
	return lock
}

func writeTestIndex(t *testing.T, path string, contents []byte) {
	t.Helper()
	if err := os.WriteFile(path+".replacement", contents, 0640); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".replacement", path); err != nil {
		t.Fatal(err)
	}
}

type messageListResponse struct {
	Messages []markedMessage `json:"messages"`
	Total    int             `json:"total"`
}

func messageStateList(t *testing.T, server *Server, user bpq.User, query string) messageListResponse {
	t.Helper()
	var result messageListResponse
	body := stateRequest(t, server, user, "GET", "/api/messages"+query, "", 200)
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func stateRequest(t *testing.T, server *Server, user bpq.User, method, path, body string, wantStatus int) []byte {
	t.Helper()
	response := httptest.NewRecorder()
	server.ServeHTTP(response, markedRequest(user, method, path, body))
	if response.Code != wantStatus {
		t.Fatalf("%s %s: got HTTP %d, want %d: %s", method, path, response.Code, wantStatus, response.Body)
	}
	return response.Body.Bytes()
}

func markedRequest(user bpq.User, method, path, body string) *http.Request {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	return request.WithContext(withUser(request.Context(), user))
}
