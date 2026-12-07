package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const messageStateCleanupInterval = 24 * time.Hour

type messageMark struct {
	Read        bool  `json:"read,omitempty"`
	Starred     bool  `json:"starred,omitempty"`
	AbsentSince int64 `json:"absent_since,omitempty"`
}

type messageStateStore struct {
	dir   string
	mu    sync.Mutex
	users map[string]map[string]messageMark
}

func openMessageStateStore(dir, bpqDir, galleryDir string) (*messageStateStore, *os.File, error) {
	bpqDir, err := filepath.EvalSymlinks(bpqDir)
	if err != nil {
		return nil, nil, err
	}
	if dir == "" {
		base := os.Getenv("XDG_STATE_HOME")
		if !filepath.IsAbs(base) {
			home, err := os.UserHomeDir()
			if err != nil {
				return nil, nil, err
			}
			base = filepath.Join(home, ".local", "state")
		}
		dir = filepath.Join(base, "linbpqpages", stateDigest(bpqDir))
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		return nil, nil, err
	}
	dir, err = resolveStatePath(dir)
	if err != nil {
		return nil, nil, err
	}
	galleryDir, err = resolveStatePath(galleryDir)
	if err != nil {
		return nil, nil, err
	}
	if isWithin(dir, bpqDir) || isWithin(dir, galleryDir) {
		return nil, nil, errors.New("el estado web debe estar fuera del directorio LinBPQ y de la galería")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, nil, err
	}
	info, err := os.Stat(dir)
	if err != nil {
		return nil, nil, err
	}
	if info.Mode().Perm()&0077 != 0 {
		return nil, nil, errors.New("el directorio de estado web debe ser privado (modo 0700)")
	}
	lock, err := os.OpenFile(filepath.Join(dir, ".lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, nil, fmt.Errorf("bloquear directorio de estado web: %w", err)
	}
	return &messageStateStore{dir: dir, users: make(map[string]map[string]messageMark)}, lock, nil
}

func isWithin(path, root string) bool {
	relative, err := filepath.Rel(root, path)
	return err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(os.PathSeparator))
}

// Resuelve los enlaces en la parte existente antes de crear directorios.
func resolveStatePath(path string) (string, error) {
	if _, err := os.Lstat(path); err == nil {
		return filepath.EvalSymlinks(path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	parent, err := resolveStatePath(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	return filepath.Join(parent, filepath.Base(path)), nil
}

func stateDigest(value string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(value)))
}

func messageStateFile(callsign string) string {
	return stateDigest(strings.ToUpper(callsign)) + ".json"
}

// Los mapas publicados son inmutables; el filtro no toma un lock por mensaje.
func (s *messageStateStore) snapshot(callsign string) (map[string]messageMark, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	name := messageStateFile(callsign)
	if marks, ok := s.users[name]; ok {
		return marks, nil
	}
	marks, err := s.load(name)
	if err == nil {
		s.users[name] = marks
	}
	return marks, err
}

func (s *messageStateStore) load(name string) (map[string]messageMark, error) {
	path := filepath.Join(s.dir, name)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("el archivo de estado web no es regular")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var marks map[string]messageMark
	if err := json.Unmarshal(data, &marks); err != nil {
		return nil, err
	}
	return marks, nil
}

func (s *messageStateStore) save(name string, marks map[string]messageMark) error {
	file, err := os.CreateTemp(s.dir, ".state-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(marks)
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), filepath.Join(s.dir, name))
}

func (s *messageStateStore) update(name string, edit func(map[string]messageMark) bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, cached := s.users[name]
	if !cached {
		var err error
		current, err = s.load(name)
		if err != nil {
			return err
		}
	}
	next := make(map[string]messageMark, len(current))
	maps.Copy(next, current)
	if !edit(next) {
		return nil
	}
	if err := s.save(name, next); err != nil {
		return err
	}
	if cached {
		s.users[name] = next
	}
	return nil
}

func (s *messageStateStore) prune(live map[string]bool, now time.Time) error {
	files, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	var result error
	for _, file := range files {
		name := file.Name()
		digest, ok := strings.CutSuffix(name, ".json")
		if !file.Type().IsRegular() || !ok || len(digest) != 64 {
			continue
		}
		if _, err := hex.DecodeString(digest); err != nil {
			continue
		}
		err := s.update(name, func(marks map[string]messageMark) bool {
			changed := false
			for key, mark := range marks {
				switch {
				case live[key]:
					if mark.AbsentSince == 0 {
						continue
					}
					mark.AbsentSince = 0
					marks[key] = mark
				case mark.AbsentSince == 0:
					mark.AbsentSince = now.Unix()
					marks[key] = mark
				case !time.Unix(mark.AbsentSince, 0).Add(messageStateCleanupInterval).After(now):
					delete(marks, key)
				default:
					continue
				}
				changed = true
			}
			return changed
		})
		if err != nil {
			result = errors.Join(result, fmt.Errorf("%s: %w", name, err))
		}
	}
	s.mu.Lock()
	clear(s.users)
	s.mu.Unlock()
	return result
}
