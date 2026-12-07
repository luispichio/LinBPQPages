package api

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"

	"linbpqpages/internal/bpq"
)

type markedMessage struct {
	bpq.Message
	MarkKey string `json:"mark_key,omitempty"`
	Read    bool   `json:"read"`
	Starred bool   `json:"starred"`
}

func (s *Server) markedMessage(message bpq.Message, marks map[string]messageMark) markedMessage {
	result := markedMessage{Message: message}
	if s.messageState != nil && !message.StateKeyAmbiguous {
		mark := marks[message.StateKey]
		result.MarkKey, result.Read, result.Starred = message.StateKey, mark.Read, mark.Starred
	}
	return result
}

// EnableMessageState configura la persistencia antes de servir peticiones.
// El llamador conserva el cierre del lock durante la vida del servidor.
func (s *Server) EnableMessageState(dir string) (io.Closer, error) {
	store, lock, err := openMessageStateStore(dir, s.store.Root(), s.store.GalleryRoot())
	if err != nil {
		return nil, err
	}
	s.messageState = store
	return lock, nil
}

func (s *Server) RunMessageStateCleanup(ctx context.Context) {
	if s.messageState == nil {
		return
	}
	ticker := time.NewTicker(messageStateCleanupInterval)
	defer ticker.Stop()
	for {
		if err := s.pruneMessageState(time.Now()); err != nil {
			s.logger.Printf("limpiar estado de mensajes: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) pruneMessageState(now time.Time) error {
	messages, err := s.store.FreshMessages()
	if err != nil {
		return err
	}
	live := make(map[string]bool, len(messages))
	for _, message := range messages {
		live[message.StateKey] = true
	}
	return s.messageState.prune(live, now)
}

func (s *Server) messageMarks(user bpq.User) (map[string]messageMark, error) {
	if s.messageState == nil {
		return nil, nil
	}
	return s.messageState.snapshot(user.Callsign)
}

func (s *Server) messageStateError(w http.ResponseWriter, err error) {
	s.logger.Printf("estado de mensajes: %v", err)
	writeError(w, http.StatusInternalServerError, "no se pudo guardar o leer el estado de mensajes")
}

func (s *Server) canChangeMessageState(w http.ResponseWriter, r *http.Request) bool {
	if !sameOrigin(r) {
		writeError(w, http.StatusForbidden, "origen de solicitud no permitido")
		return false
	}
	if s.messageState == nil {
		writeError(w, http.StatusServiceUnavailable, "estado de mensajes no disponible")
		return false
	}
	return true
}

func (s *Server) updateMessageState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPatch {
		methodNotAllowed(w, http.MethodPatch)
		return
	}
	if !s.canChangeMessageState(w, r) {
		return
	}
	number, ok := messageNumber(strings.TrimSuffix(r.URL.Path, "/state"))
	if !ok {
		writeError(w, http.StatusBadRequest, "número de mensaje inválido")
		return
	}
	var change struct {
		MarkKey string `json:"mark_key"`
		Read    *bool  `json:"read"`
		Starred *bool  `json:"starred"`
	}
	if err := decodeJSON(w, r, &change); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(change.MarkKey) != 64 || (change.Read == nil && change.Starred == nil) {
		writeError(w, http.StatusBadRequest, "se requiere la clave y al menos una marca del mensaje")
		return
	}
	messages, err := s.store.FreshMessages()
	if err != nil {
		s.logger.Printf("estado de mensajes, índice: %v", err)
		writeError(w, http.StatusServiceUnavailable, "no se pudo validar el índice de mensajes")
		return
	}
	user, _ := currentUser(r)
	message, found := findMessageNumber(messages, number)
	if !found || !messageVisibleTo(message, user) {
		writeError(w, http.StatusNotFound, "mensaje no encontrado")
		return
	}
	if message.StateKeyAmbiguous || message.StateKey != change.MarkKey {
		writeError(w, http.StatusConflict, "la referencia del mensaje cambió o es ambigua")
		return
	}
	var result messageMark
	err = s.messageState.update(messageStateFile(user.Callsign), func(marks map[string]messageMark) bool {
		previous := marks[message.StateKey]
		result = previous
		result.AbsentSince = 0
		if change.Read != nil {
			result.Read = *change.Read
		}
		if change.Starred != nil {
			result.Starred = *change.Starred
		}
		if result == previous {
			return false
		}
		if result.Read || result.Starred {
			marks[message.StateKey] = result
		} else {
			delete(marks, message.StateKey)
		}
		return true
	})
	if err != nil {
		s.messageStateError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"read": result.Read, "starred": result.Starred})
}

func (s *Server) clearReadHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		methodNotAllowed(w, http.MethodDelete)
		return
	}
	if !s.canChangeMessageState(w, r) {
		return
	}
	user, _ := currentUser(r)
	err := s.messageState.update(messageStateFile(user.Callsign), func(marks map[string]messageMark) bool {
		changed := false
		for key, mark := range marks {
			if !mark.Read {
				continue
			}
			if mark.Starred {
				mark.Read = false
				marks[key] = mark
			} else {
				delete(marks, key)
			}
			changed = true
		}
		return changed
	})
	if err != nil {
		s.messageStateError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
