package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/logtail/logtail/internal/buffer"
	"github.com/logtail/logtail/internal/models"
	"github.com/logtail/logtail/internal/websocket"
)

func newIngestHandlers(t *testing.T, retentionDays int) *Handlers {
	t.Helper()
	cfg := models.NewConfigStore("")
	c := cfg.Get()
	c.Buffer.RetentionDays = retentionDays
	if err := cfg.Update(c); err != nil {
		t.Fatal(err)
	}
	buf := buffer.NewWithOptions(10*1024*1024, buffer.DefaultReorderWindow, cfg.GetRetentionDuration())
	return NewHandlers(buf, websocket.NewHub(), cfg)
}

func ingest(t *testing.T, h *Handlers, timestamps ...string) IngestResponseExtended {
	t.Helper()
	var body bytes.Buffer
	for i, ts := range timestamps {
		line, _ := json.Marshal(map[string]any{
			"client": "c", "facility": 1, "hostname": "h", "priority": 14, "severity": 6,
			"tag": "t", "timestamp": ts, "content": "msg " + strings.Repeat("x", i),
		})
		body.Write(line)
		body.WriteByte('\n')
	}
	req := httptest.NewRequest(http.MethodPost, "/ingest", &body)
	rec := httptest.NewRecorder()
	h.HandleIngest(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("unexpected status %d: %s", rec.Code, rec.Body.String())
	}
	var resp IngestResponseExtended
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestHandleIngest_AdjustsOutOfRangeTimestamps(t *testing.T) {
	h := newIngestHandlers(t, 30)
	before := time.Now().Add(-time.Second)

	resp := ingest(t, h,
		time.Now().UTC().Add(-time.Hour).Format(time.RFC3339), // fine
		"1985-11-28T00:00:00Z",                                // decades old
		"2096-12-06T00:00:00Z",                                // far future
		"1970-01-01T00:00:00Z",                                // unset RTC
	)
	if resp.Ingested != 4 || resp.Adjusted != 3 {
		t.Fatalf("expected ingested=4 adjusted=3, got %+v", resp)
	}

	entries := h.Buffer.Query(models.LogFilter{Limit: 100}).Entries
	if len(entries) != 4 {
		t.Fatalf("expected 4 entries, got %d", len(entries))
	}

	adjusted := 0
	for _, e := range entries {
		if e.OriginalTimestamp == nil {
			if e.Timestamp.After(before) {
				t.Errorf("the in-range entry should keep its own timestamp, got %v", e.Timestamp)
			}
			continue
		}
		adjusted++
		if e.Timestamp.Before(before) || e.Timestamp.After(time.Now().Add(time.Second)) {
			t.Errorf("adjusted entry should be stamped with the arrival time, got %v", e.Timestamp)
		}
		if y := e.OriginalTimestamp.Year(); y != 1985 && y != 2096 && y != 1970 {
			t.Errorf("original timestamp not preserved: %v", e.OriginalTimestamp)
		}
	}
	if adjusted != 3 {
		t.Errorf("expected 3 entries carrying an original timestamp, got %d", adjusted)
	}

	// The reported span is sane, which is what the UI's retention figure is derived from
	st := h.Buffer.GetStats(nil, models.HistogramConfig24h)
	if span := st.NewestTimestamp.Sub(*st.OldestTimestamp); span > 2*time.Hour {
		t.Errorf("retention span should be about an hour, got %v", span)
	}
}

func TestHandleIngest_NoAdjustmentsForNormalTimestamps(t *testing.T) {
	h := newIngestHandlers(t, 30)
	now := time.Now().UTC()
	resp := ingest(t, h, now.Format(time.RFC3339), now.Add(-72*time.Hour).Format(time.RFC3339), now.Add(time.Minute).Format(time.RFC3339), "")
	if resp.Adjusted != 0 || resp.Ingested != 4 {
		t.Fatalf("expected no adjustments, got %+v", resp)
	}
}

func TestHandleIngest_RetentionDisabledStillBoundsTimestamps(t *testing.T) {
	// A config without retention_days loads as retention disabled; the guard must not
	// depend on retention, or one device with a reset clock skews the whole buffer.
	h := newIngestHandlers(t, 0)
	now := time.Now().UTC()
	resp := ingest(t, h,
		"1985-11-28T00:00:00Z",                     // implausibly old
		"2096-12-06T00:00:00Z",                     // far future
		now.AddDate(0, -6, 0).Format(time.RFC3339), // old, but plausible when nothing is purged
	)
	if resp.Ingested != 3 || resp.Adjusted != 2 {
		t.Fatalf("expected the 1985 and 2096 entries adjusted, got %+v", resp)
	}

	st := h.Buffer.GetStats(nil, models.HistogramConfig24h)
	if got := st.NewestTimestamp.Sub(*st.OldestTimestamp); got > 200*24*time.Hour {
		t.Errorf("span should be about six months, got %v", got)
	}
}
