package models

import (
	"testing"
	"time"
	"unsafe"
)

func TestToLogEntry_ClientPortStripping(t *testing.T) {
	tests := []struct {
		name           string
		client         string
		expectedClient string
	}{
		{
			name:           "IPv4 with port",
			client:         "192.168.1.10:54147",
			expectedClient: "192.168.1.10",
		},
		{
			name:           "IPv4 without port",
			client:         "192.168.1.10",
			expectedClient: "192.168.1.10",
		},
		{
			name:           "IPv6 with port",
			client:         "[::1]:54147",
			expectedClient: "::1",
		},
		{
			name:           "IPv6 without port",
			client:         "::1",
			expectedClient: "::1",
		},
		{
			name:           "hostname with port",
			client:         "myhost.example.com:8080",
			expectedClient: "myhost.example.com",
		},
		{
			name:           "hostname without port",
			client:         "myhost.example.com",
			expectedClient: "myhost.example.com",
		},
		{
			name:           "empty client",
			client:         "",
			expectedClient: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			payload := &IngestPayload{
				Client:   tt.client,
				Severity: 6,
			}
			entry, err := payload.ToLogEntry(1)
			if err != nil {
				t.Fatalf("ToLogEntry returned unexpected error: %v", err)
			}
			if entry.Client != tt.expectedClient {
				t.Errorf("Client = %q, want %q", entry.Client, tt.expectedClient)
			}
		})
	}
}

func TestLogEntry_ClampTimestamp(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	const retention = 30 * 24 * time.Hour

	tests := []struct {
		name         string
		timestamp    time.Time
		maxAge       time.Duration
		wantAdjusted bool
	}{
		{"current", now, retention, false},
		{"slightly in the past", now.Add(-2 * time.Hour), retention, false},
		{"just inside retention", now.Add(-retention + time.Minute), retention, false},
		{"just outside retention", now.Add(-retention - time.Minute), retention, true},
		{"decades old", now.AddDate(-41, 0, 0), retention, true},
		{"unix epoch", time.Unix(0, 0).UTC(), retention, true},
		{"within future skew", now.Add(MaxFutureSkew - time.Second), retention, false},
		{"beyond future skew", now.Add(MaxFutureSkew + time.Second), retention, true},
		{"far future", now.AddDate(70, 0, 0), retention, true},
		{"retention disabled keeps old entries", now.AddDate(-41, 0, 0), 0, false},
		{"retention disabled still catches the future", now.AddDate(70, 0, 0), 0, true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			entry := LogEntry{Timestamp: tt.timestamp}
			got := entry.ClampTimestamp(now, tt.maxAge, MaxFutureSkew)
			if got != tt.wantAdjusted {
				t.Fatalf("adjusted = %v, want %v", got, tt.wantAdjusted)
			}
			if tt.wantAdjusted {
				if !entry.Timestamp.Equal(now) {
					t.Errorf("timestamp = %v, want arrival time %v", entry.Timestamp, now)
				}
				if entry.OriginalTimestamp == nil || !entry.OriginalTimestamp.Equal(tt.timestamp) {
					t.Errorf("original timestamp = %v, want %v", entry.OriginalTimestamp, tt.timestamp)
				}
			} else {
				if !entry.Timestamp.Equal(tt.timestamp) || entry.OriginalTimestamp != nil {
					t.Errorf("entry should be untouched, got %+v", entry)
				}
			}
		})
	}
}

func TestLogEntry_EstimateSize_AccountsForOriginalTimestamp(t *testing.T) {
	// The size constant is documented as the struct's size on 64-bit platforms
	if unsafe.Sizeof(uintptr(0)) == 8 {
		if got := unsafe.Sizeof(LogEntry{}); got != 136 {
			t.Fatalf("sizeof(LogEntry) = %d; update EstimateSize's structSize and doc comment", got)
		}
	}

	plain := LogEntry{Content: "x", Timestamp: time.Now()}
	adjusted := plain
	original := time.Unix(0, 0)
	adjusted.OriginalTimestamp = &original
	if diff := adjusted.EstimateSize() - plain.EstimateSize(); diff != 24 {
		t.Errorf("an adjusted entry should cost 24 bytes more, got %d", diff)
	}
}
