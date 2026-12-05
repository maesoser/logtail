package api

import (
	"testing"
	"time"
)

func TestLatencyMetrics_LifetimeFieldsKeepWorking(t *testing.T) {
	var m LatencyMetrics
	snap := m.Snapshot()
	if snap.Count != 0 || snap.AvgMs != 0 || snap.Recent.Count != 0 {
		t.Fatalf("expected empty snapshot, got %+v", snap)
	}

	m.Record(10 * time.Millisecond)
	m.Record(30 * time.Millisecond)
	m.Record(20 * time.Millisecond)
	snap = m.Snapshot()
	if snap.Count != 3 || snap.AvgMs != 20 || snap.MinMs != 10 || snap.MaxMs != 30 {
		t.Errorf("unexpected lifetime stats: %+v", snap)
	}
}

func TestLatencyMetrics_RecentPercentiles(t *testing.T) {
	var m LatencyMetrics
	now := time.Now()
	for i := 1; i <= 100; i++ {
		m.recordAt(time.Duration(i)*time.Millisecond, now.Add(-time.Minute))
	}

	r := m.snapshotAt(now).Recent
	if r.Count != 100 {
		t.Fatalf("expected 100 recent samples, got %d", r.Count)
	}
	if r.P50Ms != 50 || r.P95Ms != 95 || r.MaxMs != 100 {
		t.Errorf("expected p50=50 p95=95 max=100, got %+v", r)
	}
	if r.AvgMs != 50.5 {
		t.Errorf("expected avg 50.5, got %v", r.AvgMs)
	}
	if r.WindowSeconds != int(latencyWindow.Seconds()) {
		t.Errorf("expected nominal window, got %d", r.WindowSeconds)
	}
}

func TestLatencyMetrics_RecentIgnoresOldSamplesButLifetimeKeepsThem(t *testing.T) {
	var m LatencyMetrics
	now := time.Now()
	m.recordAt(900*time.Millisecond, now.Add(-latencyWindow-time.Minute)) // outside the window
	m.recordAt(4*time.Millisecond, now.Add(-time.Second))

	snap := m.snapshotAt(now)
	if snap.Count != 2 || snap.MaxMs != 900 {
		t.Errorf("lifetime stats should keep old samples: %+v", snap)
	}
	if snap.Recent.Count != 1 || snap.Recent.MaxMs != 4 {
		t.Errorf("recent stats should only include the in-window sample: %+v", snap.Recent)
	}
}

func TestLatencyMetrics_SubMillisecondPrecision(t *testing.T) {
	var m LatencyMetrics
	now := time.Now()
	m.recordAt(250*time.Microsecond, now)

	snap := m.snapshotAt(now)
	if snap.MaxMs != 0 {
		t.Errorf("lifetime fields stay whole milliseconds, got %d", snap.MaxMs)
	}
	if snap.Recent.MaxMs != 0.25 {
		t.Errorf("expected recent max 0.25ms, got %v", snap.Recent.MaxMs)
	}
}

func TestLatencyMetrics_SampleCapKeepsNewestAndReportsCoverage(t *testing.T) {
	var m LatencyMetrics
	now := time.Now()
	// Record more than the cap, one per second, ending now: the oldest are overwritten.
	total := latencyMaxSamples + 100
	for i := 0; i < total; i++ {
		age := time.Duration(total-1-i) * 100 * time.Millisecond
		m.recordAt(time.Duration(i+1)*time.Millisecond, now.Add(-age))
	}

	snap := m.snapshotAt(now)
	if snap.Count != int64(total) {
		t.Errorf("lifetime count should include everything, got %d", snap.Count)
	}
	if snap.Recent.Count != latencyMaxSamples {
		t.Errorf("expected recent count capped at %d, got %d", latencyMaxSamples, snap.Recent.Count)
	}
	if snap.Recent.MaxMs != float64(total) {
		t.Errorf("newest sample should be retained: max %v, want %d", snap.Recent.MaxMs, total)
	}
	// 2048 samples 100ms apart cover ~204s, less than the 300s window
	if snap.Recent.WindowSeconds >= int(latencyWindow.Seconds()) || snap.Recent.WindowSeconds < 200 {
		t.Errorf("expected coverage ~204s, got %d", snap.Recent.WindowSeconds)
	}
}
