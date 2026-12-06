package buffer

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/logtail/logtail/internal/models"
)

// maxOutOfWindowShift bounds how many entries may be moved to insert one entry
// that is older than the reorder window. Inserting near either end of the buffer
// (for example an entry with a wildly wrong timestamp, which belongs at the very
// front) is always cheap; a mid-buffer insert into a huge buffer is not, and falls
// back to appending so a burst of backfilled logs cannot stall ingestion.
// It is a variable so tests can lower it.
var maxOutOfWindowShift = 50_000

const (
	// DefaultMaxSizeBytes is the default maximum buffer size (100 MB)
	DefaultMaxSizeBytes = 100 * 1024 * 1024
	// DefaultReorderWindow is the default time window for reordering out-of-order logs
	DefaultReorderWindow = 1 * time.Hour
)

// CircularBuffer is a thread-safe circular buffer for storing log entries
// limited by total memory usage in bytes and/or entry age.
type CircularBuffer struct {
	entries           []models.LogEntry
	entrySizes        []int // Size of each entry for quick eviction calculation
	maxSizeBytes      int64 // Maximum total size in bytes
	currentSize       int64 // Current total size in bytes
	count             int
	head              int // Points to the next write position
	tail              int // Points to the oldest entry
	capacity          int // Current slice capacity
	mu                sync.RWMutex
	idSeq             uint64
	onChange          func(entry *models.LogEntry) // Callback for new entries
	reorderWindow     time.Duration               // Time window for reordering out-of-order logs
	retentionDuration time.Duration               // Maximum age for entries (0 = disabled)
	stopCh            chan struct{}                // Closed to stop the background eviction goroutine
	// intern tables for low-cardinality string fields (Client, Hostname, Tag).
	// Sharing backing arrays across entries avoids repeated heap allocations for
	// repeated values (e.g. the same hostname appearing in thousands of entries).
	// Protected by mu (same as all other fields).
	internClient   map[string]string
	internHostname map[string]string
	internTag      map[string]string
}

// New creates a new circular buffer with the specified maximum size in bytes.
// If maxSizeBytes is <= 0, it defaults to 100 MB.
func New(maxSizeBytes int64) *CircularBuffer {
	return NewWithReorderWindow(maxSizeBytes, DefaultReorderWindow)
}

// NewWithReorderWindow creates a new circular buffer with custom reorder window.
// The reorder window is how far back from now an out-of-order entry is always
// placed at its sorted position. Entries older than the window are also placed
// at their sorted position as long as that is cheap (see maxOutOfWindowShift);
// otherwise they are appended at the end. A window of 0 disables reordering.
func NewWithReorderWindow(maxSizeBytes int64, reorderWindow time.Duration) *CircularBuffer {
	return NewWithOptions(maxSizeBytes, reorderWindow, 0)
}

// NewWithOptions creates a new circular buffer with all configuration options.
// - maxSizeBytes: Maximum buffer size in bytes (0 or negative = default 100 MB)
// - reorderWindow: Time window for reordering out-of-order logs (negative = default 1 hour)
// - retentionDuration: Maximum age for entries, older entries are evicted (0 = disabled)
func NewWithOptions(maxSizeBytes int64, reorderWindow, retentionDuration time.Duration) *CircularBuffer {
	if maxSizeBytes <= 0 {
		maxSizeBytes = DefaultMaxSizeBytes
	}
	if reorderWindow < 0 {
		reorderWindow = DefaultReorderWindow
	}
	if retentionDuration < 0 {
		retentionDuration = 0
	}
	// Start with a reasonable initial capacity
	initialCapacity := 10000
	return &CircularBuffer{
		entries:           make([]models.LogEntry, initialCapacity),
		entrySizes:        make([]int, initialCapacity),
		maxSizeBytes:      maxSizeBytes,
		currentSize:       0,
		capacity:          initialCapacity,
		count:             0,
		head:              0,
		tail:              0,
		reorderWindow:     reorderWindow,
		retentionDuration: retentionDuration,
		internClient:      make(map[string]string),
		internHostname:    make(map[string]string),
		internTag:         make(map[string]string),
	}
}

// SetOnChange sets a callback function that is called when a new entry is added.
// The *LogEntry pointer points into the ring buffer and is valid only for the
// duration of the callback — the callee must not retain it after returning.
// In practice the callback is invoked in a separate goroutine; callers that
// need to keep the entry must copy the value before the goroutine ends.
func (b *CircularBuffer) SetOnChange(fn func(entry *models.LogEntry)) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.onChange = fn
}

// StartRetentionEviction starts a background goroutine that periodically evicts
// entries older than the retention duration. It is a no-op when retentionDuration
// is 0 (disabled). Call Stop to terminate the goroutine.
func (b *CircularBuffer) StartRetentionEviction(interval time.Duration) {
	if b.retentionDuration <= 0 {
		return
	}
	b.mu.Lock()
	if b.stopCh != nil {
		// Already running
		b.mu.Unlock()
		return
	}
	b.stopCh = make(chan struct{})
	b.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				b.evictExpired()
			case <-b.stopCh:
				return
			}
		}
	}()
}

// evictExpired removes all entries older than the retention duration.
// Safe to call concurrently with Add and Query.
func (b *CircularBuffer) evictExpired() {
	if b.retentionDuration <= 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	cutoff := time.Now().Add(-b.retentionDuration)
	for b.count > 0 && b.entries[b.tail].Timestamp.Before(cutoff) {
		b.evictOldest()
	}
}

// Stop terminates the background retention-eviction goroutine started by
// StartRetentionEviction. Calling Stop on a buffer that has no running
// goroutine is a no-op.
func (b *CircularBuffer) Stop() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopCh != nil {
		close(b.stopCh)
		b.stopCh = nil
	}
}

// Add adds a new log entry to the buffer, inserting it in timestamp order so
// that the oldest entry is always at the tail (see findInsertPosition for the
// cases where an old entry is appended instead).
func (b *CircularBuffer) Add(entry models.LogEntry) models.LogEntry {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.addLocked(entry)
}

// internString returns the canonical copy of s from table, inserting it if absent.
// This ensures all entries sharing the same low-cardinality value (e.g. hostname)
// point to the same backing array, eliminating per-entry heap allocations.
// Must be called with b.mu held.
func internString(table map[string]string, s string) string {
	if s == "" {
		return s
	}
	if canonical, ok := table[s]; ok {
		return canonical
	}
	table[s] = s
	return s
}

// addLocked inserts a single entry into the buffer. Must be called with b.mu held.
func (b *CircularBuffer) addLocked(entry models.LogEntry) models.LogEntry {
	// Intern low-cardinality string fields to share backing arrays across entries.
	entry.Client = internString(b.internClient, entry.Client)
	entry.Hostname = internString(b.internHostname, entry.Hostname)
	entry.Tag = internString(b.internTag, entry.Tag)

	// Assign a unique ID
	entry.ID = atomic.AddUint64(&b.idSeq, 1)

	// Calculate entry size
	entrySize := entry.EstimateSize()

	// Evict oldest entries until we have room for the new one (size-based)
	for b.count > 0 && b.currentSize+int64(entrySize) > b.maxSizeBytes {
		b.evictOldest()
	}

	// Evict entries older than retention limit (time-based)
	if b.retentionDuration > 0 {
		cutoff := time.Now().Add(-b.retentionDuration)
		for b.count > 0 && b.entries[b.tail].Timestamp.Before(cutoff) {
			b.evictOldest()
		}
	}

	// Grow capacity if needed
	if b.count >= b.capacity {
		b.grow()
	}

	// Find the correct insertion position based on timestamp
	insertPos := b.findInsertPosition(entry.Timestamp)

	// Insert at the calculated position
	insertedIdx := b.insertAt(insertPos, entry, entrySize)

	// Call onChange callback if set.
	// We pass a pointer to the slot in the ring rather than copying the whole
	// struct into the goroutine closure. The goroutine must finish (or copy the
	// value) before the slot could be reused by a future eviction, which is safe
	// in practice because eviction only happens under a write lock and the
	// goroutine does not hold the lock.
	if b.onChange != nil {
		ringEntry := &b.entries[insertedIdx]
		go b.onChange(ringEntry)
	}

	return entry
}

// evictOldest removes the oldest entry from the buffer (must be called with lock held)
func (b *CircularBuffer) evictOldest() {
	if b.count == 0 {
		return
	}
	// Subtract the size of the oldest entry
	b.currentSize -= int64(b.entrySizes[b.tail])
	// Clear the entry to help GC
	b.entries[b.tail] = models.LogEntry{}
	b.entrySizes[b.tail] = 0
	// Move tail forward
	b.tail = (b.tail + 1) % b.capacity
	b.count--
}

// grow doubles the capacity of the buffer (must be called with lock held)
func (b *CircularBuffer) grow() {
	newCapacity := b.capacity * 2
	newEntries := make([]models.LogEntry, newCapacity)
	newSizes := make([]int, newCapacity)

	// Copy entries in order from tail to head
	for i := 0; i < b.count; i++ {
		oldIdx := (b.tail + i) % b.capacity
		newEntries[i] = b.entries[oldIdx]
		newSizes[i] = b.entrySizes[oldIdx]
	}

	b.entries = newEntries
	b.entrySizes = newSizes
	b.tail = 0
	b.head = b.count
	b.capacity = newCapacity
}

// findInsertPosition returns the logical index (0 = oldest, count = after the
// newest) at which an entry with the given timestamp belongs.
//
// The buffer is kept sorted by timestamp so that eviction, which always works from
// the tail, removes the oldest entries by time and the table and statistics are in
// time order. Entries equal to an existing timestamp go after it (arrival order).
//
// Entries at or after the newest timestamp are appended. Entries older than the
// reorder window get their exact slot only when shifting is cheap (at most
// maxOutOfWindowShift entries move, counting the shorter side); otherwise they are
// appended, accepting a slightly misplaced entry over a long write-lock hold.
// A reorder window of 0 disables reordering altogether.
// Must be called with lock held.
func (b *CircularBuffer) findInsertPosition(timestamp time.Time) int {
	if b.count == 0 || b.reorderWindow == 0 {
		return b.count
	}

	newestIdx := (b.head - 1 + b.capacity) % b.capacity
	if !timestamp.Before(b.entries[newestIdx].Timestamp) {
		return b.count
	}

	// First entry strictly newer than the timestamp.
	pos := sort.Search(b.count, func(i int) bool {
		return timestamp.Before(b.entries[(b.tail+i)%b.capacity].Timestamp)
	})

	if timestamp.Before(time.Now().Add(-b.reorderWindow)) {
		shift := pos
		if b.count-pos < shift {
			shift = b.count - pos
		}
		if shift > maxOutOfWindowShift {
			return b.count
		}
	}
	return pos
}

// insertAt inserts an entry at the specified logical position.
// Position is a logical index where 0 = oldest, count = after newest.
// Entries on the shorter side of the insertion point are shifted: newer entries
// move toward the head, or older entries move toward the tail, which makes
// inserting an entry older than everything else cost nothing.
// Returns the physical ring index where the entry was written.
// Must be called with lock held and after ensuring capacity (count < capacity).
func (b *CircularBuffer) insertAt(pos int, entry models.LogEntry, entrySize int) int {
	var physIdx int
	switch {
	case pos >= b.count:
		// Append at the end (most common case)
		physIdx = b.head
		b.head = (b.head + 1) % b.capacity
	case pos < b.count-pos:
		// Closer to the tail: grow the buffer by one slot at the tail and shift the
		// older entries (logical 0..pos-1) one slot toward it.
		newTail := (b.tail - 1 + b.capacity) % b.capacity
		for i := 0; i < pos; i++ {
			src := (b.tail + i) % b.capacity
			dst := (newTail + i) % b.capacity
			b.entries[dst] = b.entries[src]
			b.entrySizes[dst] = b.entrySizes[src]
		}
		physIdx = (newTail + pos) % b.capacity
		b.tail = newTail
	default:
		// Closer to the head: shift the newer entries one slot toward the head.
		for i := b.count - 1; i >= pos; i-- {
			srcIdx := (b.tail + i) % b.capacity
			dstIdx := (b.tail + i + 1) % b.capacity
			b.entries[dstIdx] = b.entries[srcIdx]
			b.entrySizes[dstIdx] = b.entrySizes[srcIdx]
		}
		physIdx = (b.tail + pos) % b.capacity
		b.head = (b.head + 1) % b.capacity
	}
	b.entries[physIdx] = entry
	b.entrySizes[physIdx] = entrySize
	b.count++
	b.currentSize += int64(entrySize)
	return physIdx
}

// AddBatch adds multiple log entries to the buffer under a single lock acquisition.
func (b *CircularBuffer) AddBatch(entries []models.LogEntry) []models.LogEntry {
	result := make([]models.LogEntry, len(entries))
	b.mu.Lock()
	defer b.mu.Unlock()
	for i, entry := range entries {
		result[i] = b.addLocked(entry)
	}
	return result
}

// Query returns log entries matching the filter criteria
func (b *CircularBuffer) Query(filter models.LogFilter) models.LogQueryResult {
	b.mu.RLock()
	defer b.mu.RUnlock()

	// Set defaults
	if filter.Limit <= 0 {
		filter.Limit = 50
	}
	if filter.Page <= 0 {
		filter.Page = 1
	}

	// Collect all matching entries (newest first)
	var matched []models.LogEntry
	for i := 0; i < b.count; i++ {
		// Read from newest to oldest
		idx := (b.head - 1 - i + b.capacity) % b.capacity
		entry := b.entries[idx]

		if b.matchesFilter(entry, filter) {
			matched = append(matched, entry)
		}
	}

	totalCount := len(matched)
	totalPages := (totalCount + filter.Limit - 1) / filter.Limit
	if totalPages == 0 {
		totalPages = 1
	}

	// Calculate pagination
	startIdx := (filter.Page - 1) * filter.Limit
	endIdx := startIdx + filter.Limit
	if startIdx > len(matched) {
		startIdx = len(matched)
	}
	if endIdx > len(matched) {
		endIdx = len(matched)
	}

	result := models.LogQueryResult{
		Entries:    matched[startIdx:endIdx],
		TotalCount: totalCount,
		Page:       filter.Page,
		Limit:      filter.Limit,
		TotalPages: totalPages,
	}

	// Ensure Entries is never nil
	if result.Entries == nil {
		result.Entries = []models.LogEntry{}
	}

	return result
}

// matchesFilter checks if an entry matches the given filter
func (b *CircularBuffer) matchesFilter(entry models.LogEntry, filter models.LogFilter) bool {
	// Filter by client (OR logic - match any of the specified clients)
	if len(filter.Client) > 0 {
		found := false
		for _, c := range filter.Client {
			if strings.EqualFold(entry.Client, c) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}

	// Filter by hostname (OR logic - match any of the specified hostnames)
	if len(filter.Hostname) > 0 {
		found := false
		for _, h := range filter.Hostname {
			if strings.EqualFold(entry.Hostname, h) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}

	// Filter by tag (OR logic - match any of the specified tags)
	if len(filter.Tag) > 0 {
		found := false
		for _, t := range filter.Tag {
			if strings.EqualFold(entry.Tag, t) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}

	// Filter by content (substring, case-insensitive)
	if filter.Content != "" && !strings.Contains(strings.ToLower(entry.Content), strings.ToLower(filter.Content)) {
		return false
	}

	// Filter by severity levels (OR logic - match any of the specified levels)
	if len(filter.Severity) > 0 {
		found := false
		for _, s := range filter.Severity {
			if entry.Severity == s {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}

	// Filter by time range
	if filter.From != nil && entry.Timestamp.Before(*filter.From) {
		return false
	}
	if filter.To != nil && entry.Timestamp.After(*filter.To) {
		return false
	}

	return true
}

// severityBucket holds count and severity breakdown for a histogram bucket
type severityBucket struct {
	count      int
	bySeverity [8]int // counts for severity levels 0-7
}

// GetStats returns buffer statistics including histogram data
// If filter is provided, the histogram will only include entries matching
// all filter criteria (client, hostname, tag, content, severity, time range)
// The histConfig parameter controls the time range and bucket size
func (b *CircularBuffer) GetStats(filter *models.LogFilter, histConfig models.HistogramConfig) models.Stats {
	b.mu.RLock()
	defer b.mu.RUnlock()

	bucketMinutes := histConfig.BucketMinutes
	numBuckets := histConfig.TotalMinutes / bucketMinutes

	stats := models.Stats{
		TotalEntries:    b.count,
		BufferSizeBytes: b.maxSizeBytes,
		UsedSizeBytes:   b.currentSize,
		Histogram:       make([]models.HistogramBucket, numBuckets),
		BucketMinutes:   bucketMinutes,
	}

	// Get current time and align to exact bucket boundary
	// For 10-min buckets: 10:23 -> 10:20, for 15-min: 10:23 -> 10:15, for 60-min: 10:23 -> 10:00
	now := time.Now().UTC()
	alignedNow := alignToBucket(now, bucketMinutes)
	intervalBuckets := make(map[int]*severityBucket) // interval offset -> bucket data

	// Optional per-hostname breakdown (interval offset -> hostname -> count)
	groupHostnames := histConfig.TopHostnames > 0
	var hostBuckets map[int]map[string]int
	var hostTotals map[string]int
	if groupHostnames {
		hostBuckets = make(map[int]map[string]int)
		hostTotals = make(map[string]int)
	}

	// Find oldest and newest timestamps and build histogram
	var oldest, newest *time.Time

	// Check if we have any filter criteria
	hasFilter := filter != nil && (len(filter.Client) > 0 || len(filter.Hostname) > 0 ||
		len(filter.Tag) > 0 || filter.Content != "" || len(filter.Severity) > 0 ||
		filter.From != nil || filter.To != nil)

	for i := 0; i < b.count; i++ {
		idx := (b.tail + i) % b.capacity
		entry := b.entries[idx]

		// Apply full filter matching if filter is provided
		if hasFilter && !b.matchesFilter(entry, *filter) {
			continue
		}

		// Track oldest and newest among matched entries only
		if oldest == nil || entry.Timestamp.Before(*oldest) {
			ts := entry.Timestamp
			oldest = &ts
		}
		if newest == nil || entry.Timestamp.After(*newest) {
			ts := entry.Timestamp
			newest = &ts
		}

		// Calculate which bucket this entry belongs to based on aligned time
		// Entry at 10:23 with alignedNow at 10:20 and 10-min buckets -> bucket 0
		// Entry at 10:13 with alignedNow at 10:20 and 10-min buckets -> bucket 1
		minutesAgo := int(alignedNow.Sub(entry.Timestamp).Minutes())
		intervalsAgo := minutesAgo / bucketMinutes
		if intervalsAgo >= 0 && intervalsAgo < numBuckets {
			if intervalBuckets[intervalsAgo] == nil {
				intervalBuckets[intervalsAgo] = &severityBucket{}
			}
			intervalBuckets[intervalsAgo].count++
			// Track severity (ensure it's in valid range 0-7)
			if entry.Severity >= 0 && entry.Severity <= 7 {
				intervalBuckets[intervalsAgo].bySeverity[entry.Severity]++
			}
			if groupHostnames {
				if hostBuckets[intervalsAgo] == nil {
					hostBuckets[intervalsAgo] = make(map[string]int)
				}
				hostBuckets[intervalsAgo][entry.Hostname]++
				hostTotals[entry.Hostname]++
			}
		}
	}

	// Pick the busiest hostnames in the window (ties broken by name for stable output)
	var topHostnames map[string]struct{}
	if groupHostnames {
		names := make([]string, 0, len(hostTotals))
		for name := range hostTotals {
			names = append(names, name)
		}
		sort.Slice(names, func(i, j int) bool {
			if hostTotals[names[i]] != hostTotals[names[j]] {
				return hostTotals[names[i]] > hostTotals[names[j]]
			}
			return names[i] < names[j]
		})
		if len(names) > histConfig.TopHostnames {
			names = names[:histConfig.TopHostnames]
		}
		stats.Hostnames = names
		topHostnames = make(map[string]struct{}, len(names))
		for _, name := range names {
			topHostnames[name] = struct{}{}
		}
	}

	stats.OldestTimestamp = oldest
	stats.NewestTimestamp = newest

	// Build histogram array (index 0 = current interval, index numBuckets-1 = oldest interval)
	labelFormat := histConfig.LabelFormat
	if labelFormat == "" {
		labelFormat = "15:04"
	}
	for i := 0; i < numBuckets; i++ {
		intervalTime := alignedNow.Add(-time.Duration(i*bucketMinutes) * time.Minute)
		bucket := intervalBuckets[i]
		histBucket := models.HistogramBucket{
			Hour: intervalTime.Format(labelFormat),
		}
		if bucket != nil {
			histBucket.Count = bucket.count
			histBucket.BySeverity = models.SeverityCounts{
				Emergency: bucket.bySeverity[0],
				Alert:     bucket.bySeverity[1],
				Critical:  bucket.bySeverity[2],
				Error:     bucket.bySeverity[3],
				Warning:   bucket.bySeverity[4],
				Notice:    bucket.bySeverity[5],
				Info:      bucket.bySeverity[6],
				Debug:     bucket.bySeverity[7],
			}
		}
		if groupHostnames {
			for hostname, count := range hostBuckets[i] {
				if _, ok := topHostnames[hostname]; !ok {
					continue
				}
				if histBucket.ByHostname == nil {
					histBucket.ByHostname = make(map[string]int)
				}
				histBucket.ByHostname[hostname] = count
			}
		}
		stats.Histogram[i] = histBucket
	}

	// Reverse so oldest is first (for display purposes)
	for i, j := 0, len(stats.Histogram)-1; i < j; i, j = i+1, j-1 {
		stats.Histogram[i], stats.Histogram[j] = stats.Histogram[j], stats.Histogram[i]
	}

	return stats
}

// alignToBucket rounds a time down to the nearest bucket boundary
// For bucketMinutes=10: 10:23 -> 10:20, 10:30 -> 10:30
// For bucketMinutes=15: 10:23 -> 10:15, 10:45 -> 10:45
// For bucketMinutes=60: 10:23 -> 10:00, 11:59 -> 11:00
func alignToBucket(t time.Time, bucketMinutes int) time.Time {
	minutes := t.Hour()*60 + t.Minute()
	alignedMinutes := (minutes / bucketMinutes) * bucketMinutes
	return time.Date(t.Year(), t.Month(), t.Day(), alignedMinutes/60, alignedMinutes%60, 0, 0, t.Location())
}

// MaxSizeBytes returns the configured maximum buffer size in bytes
func (b *CircularBuffer) MaxSizeBytes() int64 {
	return b.maxSizeBytes
}

// CurrentSizeBytes returns the current buffer usage in bytes
func (b *CircularBuffer) CurrentSizeBytes() int64 {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.currentSize
}

// Count returns the current number of entries in the buffer
func (b *CircularBuffer) Count() int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.count
}

// Clear removes all entries from the buffer
func (b *CircularBuffer) Clear() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.entries = make([]models.LogEntry, b.capacity)
	b.entrySizes = make([]int, b.capacity)
	b.currentSize = 0
	b.count = 0
	b.head = 0
	b.tail = 0
}

// GetUniqueValues returns unique values for a specific field (for filter dropdowns)
func (b *CircularBuffer) GetUniqueValues(field string) []string {
	b.mu.RLock()
	defer b.mu.RUnlock()

	seen := make(map[string]bool)
	var values []string

	for i := 0; i < b.count; i++ {
		idx := (b.tail + i) % b.capacity
		entry := b.entries[idx]

		var value string
		switch field {
		case "client":
			value = entry.Client
		case "hostname":
			value = entry.Hostname
		case "tag":
			value = entry.Tag
		case "facility":
			value = fmt.Sprintf("%d", entry.Facility)
		default:
			continue
		}

		if value != "" && !seen[value] {
			seen[value] = true
			values = append(values, value)
		}
	}

	return values
}

// GetTopStats returns the top N values for hostnames, tags, clients, and severity distribution.
// The filter parameter allows filtering the entries before calculating stats.
// The limit parameter specifies how many top values to return for each field.
func (b *CircularBuffer) GetTopStats(filter *models.LogFilter, limit int) models.TopStats {
	b.mu.RLock()
	defer b.mu.RUnlock()

	if limit <= 0 {
		limit = 10
	}

	// Count maps for each field
	hostnameCounts := make(map[string]int)
	tagCounts := make(map[string]int)
	clientCounts := make(map[string]int)
	severityCounts := make(map[int]int)
	totalMatched := 0

	// Check if we have any filter criteria
	hasFilter := filter != nil && (len(filter.Client) > 0 || len(filter.Hostname) > 0 ||
		len(filter.Tag) > 0 || filter.Content != "" || len(filter.Severity) > 0 ||
		filter.From != nil || filter.To != nil)

	// Iterate through all entries
	for i := 0; i < b.count; i++ {
		idx := (b.tail + i) % b.capacity
		entry := b.entries[idx]

		// Apply filter if provided
		if hasFilter && !b.matchesFilter(entry, *filter) {
			continue
		}

		totalMatched++

		// Count hostnames
		if entry.Hostname != "" {
			hostnameCounts[entry.Hostname]++
		}

		// Count tags
		if entry.Tag != "" {
			tagCounts[entry.Tag]++
		}

		// Count clients
		if entry.Client != "" {
			clientCounts[entry.Client]++
		}

		// Count severities
		if entry.Severity >= 0 && entry.Severity <= 7 {
			severityCounts[entry.Severity]++
		}
	}

	// Convert maps to sorted slices
	stats := models.TopStats{
		Hostnames:  topNFromMap(hostnameCounts, limit),
		Tags:       topNFromMap(tagCounts, limit),
		Clients:    topNFromMap(clientCounts, limit),
		Severities: topSeverities(severityCounts),
		Total:      totalMatched,
	}

	return stats
}

// topNFromMap converts a count map to a sorted slice of TopValueItem, returning top N
func topNFromMap(counts map[string]int, limit int) []models.TopValueItem {
	// Convert map to slice
	items := make([]models.TopValueItem, 0, len(counts))
	for value, count := range counts {
		items = append(items, models.TopValueItem{Value: value, Count: count})
	}

	// Sort by count descending
	sort.Slice(items, func(i, j int) bool {
		return items[i].Count > items[j].Count
	})

	// Return top N
	if len(items) > limit {
		items = items[:limit]
	}

	return items
}

// topSeverities converts severity counts to a sorted slice of TopSeverityItem
func topSeverities(counts map[int]int) []models.TopSeverityItem {
	items := make([]models.TopSeverityItem, 0, len(counts))
	for level, count := range counts {
		items = append(items, models.TopSeverityItem{
			Level: level,
			Name:  models.SeverityName(level),
			Count: count,
		})
	}

	// Sort by count descending
	sort.Slice(items, func(i, j int) bool {
		return items[i].Count > items[j].Count
	})

	return items
}
