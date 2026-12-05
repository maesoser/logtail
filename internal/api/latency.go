package api

import (
	"math"
	"sort"
	"sync"
	"time"
)

const (
	// latencyWindow is how far back "recent" latency statistics look.
	latencyWindow = 5 * time.Minute
	// latencyMaxSamples bounds memory: the newest samples are kept even if that
	// means covering less than latencyWindow under heavy traffic.
	latencyMaxSamples = 2048
)

type latencySample struct {
	at time.Time
	d  time.Duration
}

// LatencyMetrics tracks latency statistics for an operation: lifetime totals
// plus a bounded window of recent samples for percentiles.
// All fields are protected by a single mutex so Record and Snapshot always
// produce a consistent, race-free view.
type LatencyMetrics struct {
	mu      sync.Mutex
	count   int64
	totalMs int64
	minMs   int64
	maxMs   int64

	samples []latencySample // ring buffer, at most latencyMaxSamples
	next    int             // index of the slot to overwrite next once full
}

// RecentLatency summarizes the samples recorded within the recent window.
type RecentLatency struct {
	// WindowSeconds is the time actually covered by the samples (shorter than
	// the nominal window when the sample cap was hit).
	WindowSeconds int     `json:"windowSeconds"`
	Count         int     `json:"count"`
	AvgMs         float64 `json:"avgMs"`
	P50Ms         float64 `json:"p50Ms"`
	P95Ms         float64 `json:"p95Ms"`
	MaxMs         float64 `json:"maxMs"`
}

// LatencySnapshot is the JSON shape reported under /health "latency".
// The lifetime fields keep their original names and whole-millisecond units.
type LatencySnapshot struct {
	Count  int64         `json:"count"`
	AvgMs  int64         `json:"avgMs"`
	MinMs  int64         `json:"minMs"`
	MaxMs  int64         `json:"maxMs"`
	Recent RecentLatency `json:"recent"`
}

// Record records a latency measurement.
func (m *LatencyMetrics) Record(duration time.Duration) {
	m.recordAt(duration, time.Now())
}

func (m *LatencyMetrics) recordAt(duration time.Duration, at time.Time) {
	ms := duration.Milliseconds()
	m.mu.Lock()
	defer m.mu.Unlock()

	m.count++
	m.totalMs += ms
	if m.count == 1 || ms < m.minMs {
		m.minMs = ms
	}
	if ms > m.maxMs {
		m.maxMs = ms
	}

	sample := latencySample{at: at, d: duration}
	if len(m.samples) < latencyMaxSamples {
		m.samples = append(m.samples, sample)
		return
	}
	m.samples[m.next] = sample
	m.next = (m.next + 1) % latencyMaxSamples
}

// Snapshot returns a consistent view of the lifetime and recent statistics.
func (m *LatencyMetrics) Snapshot() LatencySnapshot {
	return m.snapshotAt(time.Now())
}

func (m *LatencyMetrics) snapshotAt(now time.Time) LatencySnapshot {
	m.mu.Lock()
	defer m.mu.Unlock()

	snap := LatencySnapshot{Count: m.count, MinMs: m.minMs, MaxMs: m.maxMs}
	if m.count > 0 {
		snap.AvgMs = m.totalMs / m.count
	}

	cutoff := now.Add(-latencyWindow)
	recent := make([]time.Duration, 0, len(m.samples))
	oldest := now
	for _, s := range m.samples {
		if s.at.Before(cutoff) {
			continue
		}
		recent = append(recent, s.d)
		if s.at.Before(oldest) {
			oldest = s.at
		}
	}

	snap.Recent.WindowSeconds = int(latencyWindow.Seconds())
	if len(m.samples) == latencyMaxSamples && len(recent) == latencyMaxSamples {
		// The cap, not the window, bounded the samples: report what they cover.
		snap.Recent.WindowSeconds = int(now.Sub(oldest).Seconds())
	}
	if len(recent) == 0 {
		return snap
	}

	sort.Slice(recent, func(i, j int) bool { return recent[i] < recent[j] })
	var total time.Duration
	for _, d := range recent {
		total += d
	}
	snap.Recent.Count = len(recent)
	snap.Recent.AvgMs = toMs(total / time.Duration(len(recent)))
	snap.Recent.P50Ms = toMs(percentile(recent, 0.50))
	snap.Recent.P95Ms = toMs(percentile(recent, 0.95))
	snap.Recent.MaxMs = toMs(recent[len(recent)-1])
	return snap
}

// percentile returns the nearest-rank percentile of an ascending-sorted slice.
func percentile(sorted []time.Duration, p float64) time.Duration {
	rank := int(math.Ceil(p * float64(len(sorted))))
	if rank < 1 {
		rank = 1
	}
	return sorted[rank-1]
}

// toMs converts a duration to milliseconds with microsecond precision, rounded
// to two decimals (sub-millisecond requests are common and would otherwise show as 0).
func toMs(d time.Duration) float64 {
	return math.Round(float64(d)/float64(time.Millisecond)*100) / 100
}
