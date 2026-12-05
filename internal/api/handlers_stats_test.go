package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/logtail/logtail/internal/buffer"
	"github.com/logtail/logtail/internal/models"
	"github.com/logtail/logtail/internal/websocket"
)

func newTestHandlers(t *testing.T) *Handlers {
	t.Helper()
	buf := buffer.New(10 * 1024 * 1024)
	now := time.Now().UTC()
	for _, host := range []string{"a", "a", "a", "b", "b", "c"} {
		buf.Add(models.LogEntry{Hostname: host, Timestamp: now, Content: "msg", Severity: 6})
	}
	return NewHandlers(buf, websocket.NewHub(), nil)
}

func getStats(t *testing.T, h *Handlers, rawQuery string) (*httptest.ResponseRecorder, models.Stats) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/stats?"+rawQuery, nil)
	rec := httptest.NewRecorder()
	h.HandleGetStats(rec, req)
	var stats models.Stats
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &stats); err != nil {
			t.Fatalf("invalid JSON: %v", err)
		}
	}
	return rec, stats
}

func TestHandleGetStats_GroupBy(t *testing.T) {
	h := newTestHandlers(t)

	tests := []struct {
		name          string
		query         string
		wantStatus    int
		wantHostnames []string
	}{
		{"no grouping", "range=24h", http.StatusOK, nil},
		{"group by hostname", "groupBy=hostname", http.StatusOK, []string{"a", "b", "c"}},
		{"custom limit", "groupBy=hostname&groupLimit=2", http.StatusOK, []string{"a", "b"}},
		{"limit is capped, not rejected", "groupBy=hostname&groupLimit=500", http.StatusOK, []string{"a", "b", "c"}},
		{"unknown groupBy", "groupBy=tag", http.StatusBadRequest, nil},
		{"non-numeric limit", "groupBy=hostname&groupLimit=abc", http.StatusBadRequest, nil},
		{"zero limit", "groupBy=hostname&groupLimit=0", http.StatusBadRequest, nil},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec, stats := getStats(t, h, tt.query)
			if rec.Code != tt.wantStatus {
				t.Fatalf("expected status %d, got %d (%s)", tt.wantStatus, rec.Code, rec.Body.String())
			}
			if len(stats.Hostnames) != len(tt.wantHostnames) {
				t.Fatalf("expected hostnames %v, got %v", tt.wantHostnames, stats.Hostnames)
			}
			for i := range tt.wantHostnames {
				if stats.Hostnames[i] != tt.wantHostnames[i] {
					t.Fatalf("expected hostnames %v, got %v", tt.wantHostnames, stats.Hostnames)
				}
			}
		})
	}
}
