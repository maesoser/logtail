package api

import (
	"bufio"
	"compress/gzip"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/logtail/logtail/internal/buffer"
	"github.com/logtail/logtail/internal/models"
	"github.com/logtail/logtail/internal/websocket"
)

const scannerBufSize = 1024 * 1024 // 1 MB

// scannerBufPool pools the 1 MB byte slices used as bufio.Scanner backing buffers.
// Reusing them across ingest requests avoids a large allocation on every POST /ingest.
var scannerBufPool = sync.Pool{
	New: func() interface{} {
		b := make([]byte, scannerBufSize)
		return &b
	},
}

// LatencyMetrics tracks latency statistics for different operations.
// All fields are protected by a single mutex so Record and Get always
// produce a consistent, race-free snapshot.
type LatencyMetrics struct {
	mu      sync.Mutex
	count   int64
	totalMs int64
	minMs   int64
	maxMs   int64
}

// Record records a latency measurement in milliseconds.
func (m *LatencyMetrics) Record(duration time.Duration) {
	ms := duration.Milliseconds()
	m.mu.Lock()
	m.count++
	m.totalMs += ms
	if m.count == 1 || ms < m.minMs {
		m.minMs = ms
	}
	if ms > m.maxMs {
		m.maxMs = ms
	}
	m.mu.Unlock()
}

// Get returns a consistent snapshot of the current latency statistics.
func (m *LatencyMetrics) Get() map[string]int64 {
	m.mu.Lock()
	count := m.count
	totalMs := m.totalMs
	minMs := m.minMs
	maxMs := m.maxMs
	m.mu.Unlock()

	var avgMs int64
	if count > 0 {
		avgMs = totalMs / count
	}

	return map[string]int64{
		"count": count,
		"avgMs": avgMs,
		"minMs": minMs,
		"maxMs": maxMs,
	}
}

// Handlers contains all HTTP handler functions
type Handlers struct {
	Buffer        *buffer.CircularBuffer
	Hub           *websocket.Hub
	Config        *models.ConfigStore
	IngestLatency *LatencyMetrics
	QueryLatency  *LatencyMetrics
}

// NewHandlers creates a new Handlers instance
func NewHandlers(buf *buffer.CircularBuffer, hub *websocket.Hub, config *models.ConfigStore) *Handlers {
	return &Handlers{
		Buffer:        buf,
		Hub:           hub,
		Config:        config,
		IngestLatency: &LatencyMetrics{},
		QueryLatency:  &LatencyMetrics{},
	}
}

// IngestResponse represents the response from the ingest endpoint
type IngestResponse struct {
	Ingested int      `json:"ingested"`
	Errors   []string `json:"errors,omitempty"`
}

// IngestResponseExtended represents the response from the ingest endpoint with exclusion info
type IngestResponseExtended struct {
	Ingested int      `json:"ingested"`
	Excluded int      `json:"excluded,omitempty"`
	Errors   []string `json:"errors,omitempty"`
}

// HandleIngest handles POST /ingest for gzip-compressed JSONL payloads
func (h *Handlers) HandleIngest(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	defer func() {
		h.IngestLatency.Record(time.Since(start))
	}()

	if r.Method != http.MethodPost {
		log.Println("Invalid method for /ingest:", r.Method)
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// Check authorization if token is configured.
	// Use constant-time comparison to prevent timing-based token oracle attacks.
	ingestToken := h.Config.GetIngestToken()
	if ingestToken != "" {
		authHeader := r.Header.Get("Authorization")
		if subtle.ConstantTimeCompare([]byte(authHeader), []byte(ingestToken)) != 1 {
			log.Println("Unauthorized ingest request: invalid or missing Authorization header")
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
	}

	// Get exclusion patterns and reclassify config
	exclusionPatterns := h.Config.GetExclusionPatterns()
	reclassifyConfig := h.Config.GetReclassifyConfig()

	// Limit the total request body to 512 MB to prevent OOM from oversized payloads.
	// Compressed gzip requests will be well under this; uncompressed JSONL is capped here.
	const maxBodyBytes = 512 << 20 // 512 MB
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)

	var reader io.Reader = r.Body

	// Check if content is gzip-compressed
	if r.Header.Get("Content-Encoding") == "gzip" {
		gzReader, err := gzip.NewReader(r.Body)
		if err != nil {
			log.Printf("Failed to create gzip reader: %v", err)
			http.Error(w, "Failed to decompress gzip payload", http.StatusBadRequest)
			return
		}
		defer gzReader.Close()
		reader = gzReader
	}

	// Parse JSONL (JSON Lines).
	// Borrow a pooled 1 MB buffer to avoid a large heap allocation per request.
	scanBufPtr := scannerBufPool.Get().(*[]byte)
	defer scannerBufPool.Put(scanBufPtr)
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(*scanBufPtr, scannerBufSize)

	var ingested int
	var excluded int
	var errors []string

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}

		var payload models.IngestPayload
		if err := json.Unmarshal(line, &payload); err != nil {
			log.Printf("Failed to unmarshal JSON line: %v", err)
			errors = append(errors, "Invalid JSON: "+err.Error())
			continue
		}

		entry, err := payload.ToLogEntry(0) // ID will be assigned by buffer
		if err != nil {
			log.Printf("Validation error for log entry: %v", err)
			errors = append(errors, "Validation error: "+err.Error())
			continue
		}

		// Lower-case content once and use it for both exclusion and reclassification
		// to avoid allocating two separate lowercase copies per entry.
		contentLower := strings.ToLower(entry.Content)

		// Check exclusion patterns
		if shouldExcludeLower(contentLower, exclusionPatterns) {
			excluded++
			continue
		}

		// Optionally reclassify severity based on content patterns
		applyReclassificationLower(entry, contentLower, reclassifyConfig)

		h.Buffer.Add(*entry) // Add takes by value; entry is pointer from ToLogEntry
		ingested++
	}

	if err := scanner.Err(); err != nil {
		log.Printf("Scanner error: %v", err)
		errors = append(errors, "Scanner error: "+err.Error())
	}

	// Broadcast updated stats and top-stats to all connected WebSocket clients.
	// Done once per ingest request (not per entry) since both calls do a full
	// buffer scan. Runs in a goroutine so it doesn't delay the HTTP response.
	// BroadcastStats/BroadcastTopStats use non-blocking sends internally, so
	// this goroutine will not leak even if the hub's channel is momentarily full.
	if ingested > 0 && h.Hub.ClientCount() > 0 {
		go func() {
			h.Hub.BroadcastStats(h.Buffer.GetStats(nil, models.HistogramConfig24h))
			h.Hub.BroadcastTopStats(h.Buffer.GetTopStats(nil, 10))
		}()
	}

	response := IngestResponseExtended{
		Ingested: ingested,
		Excluded: excluded,
		Errors:   errors,
	}

	w.Header().Set("Content-Type", "application/json")
	if len(errors) > 0 && ingested == 0 {
		w.WriteHeader(http.StatusBadRequest)
	} else if len(errors) > 0 {
		w.WriteHeader(http.StatusPartialContent)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	json.NewEncoder(w).Encode(response)
}

// parseTimeParam parses a named RFC3339 query parameter.
// Returns (nil, nil) when the parameter is absent.
// Returns (nil, error) when the parameter is present but not valid RFC3339.
// Accepts both RFC3339 (seconds precision) and RFC3339Nano (sub-second precision,
// as produced by JavaScript's Date.toISOString()).
func parseTimeParam(query string, paramName string) (*time.Time, error) {
	if query == "" {
		return nil, nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, query); err == nil {
			return &t, nil
		}
	}
	return nil, fmt.Errorf("invalid %s: must be RFC3339 (e.g. 2006-01-02T15:04:05Z)", paramName)
}

// parseRangeParam parses a duration range string like "24h", "1d", "30m".
// Returns the calculated "from" time (now minus the duration) or nil if parsing fails.
// Supported units: m (minutes), h (hours), d (days), w (weeks).
func parseRangeParam(rangeStr string) (*time.Time, error) {
	if rangeStr == "" {
		return nil, nil
	}

	// Use regex pattern to parse duration: number followed by unit
	var value int
	var unit string
	if _, err := fmt.Sscanf(rangeStr, "%d%s", &value, &unit); err != nil {
		return nil, fmt.Errorf("invalid range format: %s (expected format like \"24h\", \"1d\")", rangeStr)
	}

	if value <= 0 {
		return nil, fmt.Errorf("range value must be positive: %d", value)
	}

	var duration time.Duration
	switch unit {
	case "m", "min":
		duration = time.Duration(value) * time.Minute
	case "h", "hr":
		duration = time.Duration(value) * time.Hour
	case "d", "day":
		duration = time.Duration(value) * 24 * time.Hour
	case "w", "wk":
		duration = time.Duration(value) * 7 * 24 * time.Hour
	default:
		return nil, fmt.Errorf("unsupported range unit: %s (supported: m, h, d, w)", unit)
	}

	from := time.Now().UTC().Add(-duration)
	return &from, nil
}

// shouldExclude checks if content contains any of the exclusion patterns.
func shouldExclude(content string, patterns []string) bool {
	if len(patterns) == 0 {
		return false
	}
	return shouldExcludeLower(strings.ToLower(content), patterns)
}

// shouldExcludeLower is like shouldExclude but accepts a pre-lowercased content
// string to avoid a redundant allocation when the caller already has one.
func shouldExcludeLower(contentLower string, patterns []string) bool {
	for _, pattern := range patterns {
		if pattern != "" && strings.Contains(contentLower, strings.ToLower(pattern)) {
			return true
		}
	}
	return false
}

// applyReclassification checks whether the log entry's severity should be overridden
// based on content pattern matches and the active reclassify configuration.
// It mutates the entry in place and sets Reclassified=true if a change was made.
func applyReclassification(entry *models.LogEntry, cfg models.ReclassifyConfig) {
	applyReclassificationLower(entry, strings.ToLower(entry.Content), cfg)
}

// applyReclassificationLower is like applyReclassification but accepts a
// pre-lowercased content string to avoid a redundant allocation when the caller
// already has one.
func applyReclassificationLower(entry *models.LogEntry, contentLower string, cfg models.ReclassifyConfig) {
	// INFO (6) → ERROR (3) when content matches an error pattern
	if cfg.InfoToError && entry.Severity == int(models.SeverityInfo) {
		for _, pattern := range cfg.InfoToErrorPatterns {
			if pattern != "" && strings.Contains(contentLower, strings.ToLower(pattern)) {
				entry.Severity = int(models.SeverityError)
				entry.Reclassified = true
				return
			}
		}
	}

	// ERROR (3) → WARNING (4) when content matches a warning pattern
	if cfg.ErrorToWarning && entry.Severity == int(models.SeverityError) {
		for _, pattern := range cfg.ErrorToWarningPatterns {
			if pattern != "" && strings.Contains(contentLower, strings.ToLower(pattern)) {
				entry.Severity = int(models.SeverityWarning)
				entry.Reclassified = true
				return
			}
		}
	}
}

// filterEmptyStrings returns a slice with empty strings removed
func filterEmptyStrings(s []string) []string {
	if len(s) == 0 {
		return nil
	}
	result := make([]string, 0, len(s))
	for _, v := range s {
		if v != "" {
			result = append(result, v)
		}
	}
	if len(result) == 0 {
		return nil
	}
	return result
}

// HandleGetLogs handles GET /api/logs with filtering and pagination
func (h *Handlers) HandleGetLogs(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	defer func() {
		h.QueryLatency.Record(time.Since(start))
	}()

	query := r.URL.Query()

	filter := models.LogFilter{
		Client:   filterEmptyStrings(query["client"]),
		Hostname: filterEmptyStrings(query["hostname"]),
		Tag:      filterEmptyStrings(query["tag"]),
		Content:  query.Get("content"),
	}

	// Parse severity filter (multiple values supported)
	if severityStr := query.Get("severity"); severityStr != "" {
		for _, s := range query["severity"] {
			if level, err := strconv.Atoi(s); err == nil && level >= 0 && level <= 7 {
				filter.Severity = append(filter.Severity, level)
			}
		}
	}

	// Parse pagination
	if pageStr := query.Get("page"); pageStr != "" {
		if page, err := strconv.Atoi(pageStr); err == nil && page > 0 {
			filter.Page = page
		}
	}
	if filter.Page == 0 {
		filter.Page = 1
	}

	if limitStr := query.Get("limit"); limitStr != "" {
		if limit, err := strconv.Atoi(limitStr); err == nil && limit > 0 && limit <= 500 {
			filter.Limit = limit
		}
	}
	if filter.Limit == 0 {
		filter.Limit = 50
	}

	// Parse time range — return 400 on malformed timestamps so callers are
	// not silently served unfiltered results.
	from, err := parseTimeParam(query.Get("from"), "from")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	filter.From = from

	to, err := parseTimeParam(query.Get("to"), "to")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	filter.To = to

	result := h.Buffer.Query(filter)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

const (
	defaultGroupLimit = 10
	maxGroupLimit     = 20
)

// HandleGetStats handles GET /api/stats
// Accepts optional "range" query parameter: "8h", "24h", "5d" or "21d" (default: "24h"),
// the usual log filters, and "groupBy=hostname" (with optional "groupLimit") to also
// break each bucket down by the busiest hostnames.
func (h *Handlers) HandleGetStats(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	// Parse all filter parameters for histogram filtering
	filter := models.LogFilter{
		Client:   filterEmptyStrings(query["client"]),
		Hostname: filterEmptyStrings(query["hostname"]),
		Tag:      filterEmptyStrings(query["tag"]),
		Content:  query.Get("content"),
	}

	// Parse severity filter (multiple values supported)
	if severityStr := query.Get("severity"); severityStr != "" {
		for _, s := range query["severity"] {
			if level, err := strconv.Atoi(s); err == nil && level >= 0 && level <= 7 {
				filter.Severity = append(filter.Severity, level)
			}
		}
	}

	// Parse time range — return 400 on malformed timestamps.
	from, err := parseTimeParam(query.Get("from"), "from")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	filter.From = from

	to, err := parseTimeParam(query.Get("to"), "to")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	filter.To = to

	// Parse histogram range preset (8h, 24h, 5d) - default to 24h
	histConfig := models.GetHistogramConfig(query.Get("range"))

	// Optional hostname grouping: groupBy=hostname adds a per-bucket breakdown for
	// the busiest hostnames (groupLimit, default 10, max 20).
	switch groupBy := query.Get("groupBy"); groupBy {
	case "":
	case "hostname":
		limit := defaultGroupLimit
		if raw := query.Get("groupLimit"); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 {
				http.Error(w, "invalid groupLimit: must be a positive integer", http.StatusBadRequest)
				return
			}
			limit = min(n, maxGroupLimit)
		}
		histConfig.TopHostnames = limit
	default:
		http.Error(w, "invalid groupBy: supported values are \"hostname\"", http.StatusBadRequest)
		return
	}

	stats := h.Buffer.GetStats(&filter, histConfig)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(stats)
}

// HandleGetUniqueValues handles GET /api/values/{field}
func (h *Handlers) HandleGetUniqueValues(w http.ResponseWriter, r *http.Request) {
	field := r.URL.Query().Get("field")
	if field == "" {
		http.Error(w, "field parameter is required", http.StatusBadRequest)
		return
	}

	values := h.Buffer.GetUniqueValues(field)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string][]string{"values": values})
}

// HandleGetTopStats handles GET /api/top
// Returns the top N values for hostnames, tags, clients, and severity distribution
// Accepts optional "range" query parameter (e.g., "24h", "1d", "30m") to infer the "from" time.
func (h *Handlers) HandleGetTopStats(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	// Parse filter parameters (same as other endpoints)
	filter := models.LogFilter{
		Client:   filterEmptyStrings(query["client"]),
		Hostname: filterEmptyStrings(query["hostname"]),
		Tag:      filterEmptyStrings(query["tag"]),
		Content:  query.Get("content"),
	}

	// Parse severity filter
	if severityStr := query.Get("severity"); severityStr != "" {
		for _, s := range query["severity"] {
			if level, err := strconv.Atoi(s); err == nil && level >= 0 && level <= 7 {
				filter.Severity = append(filter.Severity, level)
			}
		}
	}

	// Parse time range — return 400 on malformed timestamps.
	from, err := parseTimeParam(query.Get("from"), "from")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// If "from" is not provided but "range" is, calculate "from" from the range
	if from == nil && query.Get("range") != "" {
		rangeFrom, err := parseRangeParam(query.Get("range"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		from = rangeFrom
	}
	filter.From = from

	to, err := parseTimeParam(query.Get("to"), "to")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	filter.To = to

	// Parse limit (default: 10, max: 50)
	limit := 10
	if limitStr := query.Get("limit"); limitStr != "" {
		if l, err := strconv.Atoi(limitStr); err == nil && l > 0 && l <= 50 {
			limit = l
		}
	}

	stats := h.Buffer.GetTopStats(&filter, limit)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(stats)
}

// HandleWebSocket handles WebSocket connections
func (h *Handlers) HandleWebSocket(w http.ResponseWriter, r *http.Request) {
	h.Hub.ServeWS(w, r)
}

// HandleHealth handles GET /health
func (h *Handlers) HandleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"status":          "healthy",
		"bufferCount":     h.Buffer.Count(),
		"bufferSizeBytes": h.Buffer.MaxSizeBytes(),
		"bufferUsedBytes": h.Buffer.CurrentSizeBytes(),
		"wsClients":       h.Hub.ClientCount(),
		"latency": map[string]interface{}{
			"ingest": h.IngestLatency.Get(),
			"query":  h.QueryLatency.Get(),
		},
	})
}

// SetupWebSocketBroadcast configures the buffer to broadcast new entries via WebSocket
func (h *Handlers) SetupWebSocketBroadcast() {
	h.Buffer.SetOnChange(func(entry *models.LogEntry) {
		h.Hub.BroadcastLogEntry(entry)
	})
}

// ConfigResponse represents the configuration returned to the frontend
// Note: We don't expose the actual token value for security, just whether it's set
type ConfigResponse struct {
	Server struct {
		Port int `json:"port"`
	} `json:"server"`
	Ingest struct {
		HasAuthToken      bool     `json:"hasAuthToken"`
		ExclusionPatterns []string `json:"exclusionPatterns"`
	} `json:"ingest"`
	Buffer struct {
		SizeMB          int    `json:"sizeMB"`
		RetentionDays   int    `json:"retentionDays"`
		PersistPath     string `json:"persistPath"`
		AutoSaveMinutes int    `json:"autoSaveMinutes"`
	} `json:"buffer"`
	Reclassify struct {
		InfoToError            bool     `json:"infoToError"`
		InfoToErrorPatterns    []string `json:"infoToErrorPatterns"`
		ErrorToWarning         bool     `json:"errorToWarning"`
		ErrorToWarningPatterns []string `json:"errorToWarningPatterns"`
	} `json:"reclassify"`
	ConfigFile string `json:"configFile"`
}

// ConfigUpdateRequest represents a configuration update request from the frontend
type ConfigUpdateRequest struct {
	Server *struct {
		Port *int `json:"port,omitempty"`
	} `json:"server,omitempty"`
	Ingest *struct {
		AuthToken         *string  `json:"authToken,omitempty"`
		ExclusionPatterns []string `json:"exclusionPatterns,omitempty"`
	} `json:"ingest,omitempty"`
	Buffer *struct {
		SizeMB          *int    `json:"sizeMB,omitempty"`
		RetentionDays   *int    `json:"retentionDays,omitempty"`
		PersistPath     *string `json:"persistPath,omitempty"`
		AutoSaveMinutes *int    `json:"autoSaveMinutes,omitempty"`
	} `json:"buffer,omitempty"`
	Reclassify *struct {
		InfoToError            *bool    `json:"infoToError,omitempty"`
		InfoToErrorPatterns    []string `json:"infoToErrorPatterns,omitempty"`
		ErrorToWarning         *bool    `json:"errorToWarning,omitempty"`
		ErrorToWarningPatterns []string `json:"errorToWarningPatterns,omitempty"`
	} `json:"reclassify,omitempty"`
}

// HandleGetConfig handles GET /api/config
func (h *Handlers) HandleGetConfig(w http.ResponseWriter, r *http.Request) {
	config := h.Config.Get()

	response := ConfigResponse{
		ConfigFile: h.Config.GetFilePath(),
	}
	response.Server.Port = config.Server.Port
	response.Ingest.HasAuthToken = config.Ingest.AuthToken != ""
	response.Ingest.ExclusionPatterns = config.Ingest.ExclusionPatterns
	response.Buffer.SizeMB = config.Buffer.SizeMB
	response.Buffer.RetentionDays = config.Buffer.RetentionDays
	response.Buffer.PersistPath = config.Buffer.PersistPath
	response.Buffer.AutoSaveMinutes = config.Buffer.AutoSaveMinutes
	response.Reclassify.InfoToError = config.Reclassify.InfoToError
	response.Reclassify.InfoToErrorPatterns = config.Reclassify.InfoToErrorPatterns
	response.Reclassify.ErrorToWarning = config.Reclassify.ErrorToWarning
	response.Reclassify.ErrorToWarningPatterns = config.Reclassify.ErrorToWarningPatterns

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// HandleUpdateConfig handles PUT /api/config
func (h *Handlers) HandleUpdateConfig(w http.ResponseWriter, r *http.Request) {
	var req ConfigUpdateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	// Get current config
	current := h.Config.Get()

	// Update only the fields that were provided
	if req.Server != nil && req.Server.Port != nil {
		current.Server.Port = *req.Server.Port
	}
	if req.Ingest != nil {
		if req.Ingest.AuthToken != nil {
			current.Ingest.AuthToken = *req.Ingest.AuthToken
		}
		if req.Ingest.ExclusionPatterns != nil {
			current.Ingest.ExclusionPatterns = req.Ingest.ExclusionPatterns
		}
	}
	if req.Buffer != nil {
		if req.Buffer.SizeMB != nil {
			current.Buffer.SizeMB = *req.Buffer.SizeMB
		}
		if req.Buffer.RetentionDays != nil {
			current.Buffer.RetentionDays = *req.Buffer.RetentionDays
		}
		if req.Buffer.PersistPath != nil {
			current.Buffer.PersistPath = *req.Buffer.PersistPath
		}
		if req.Buffer.AutoSaveMinutes != nil {
			current.Buffer.AutoSaveMinutes = *req.Buffer.AutoSaveMinutes
		}
	}
	if req.Reclassify != nil {
		if req.Reclassify.InfoToError != nil {
			current.Reclassify.InfoToError = *req.Reclassify.InfoToError
		}
		if req.Reclassify.InfoToErrorPatterns != nil {
			current.Reclassify.InfoToErrorPatterns = req.Reclassify.InfoToErrorPatterns
		}
		if req.Reclassify.ErrorToWarning != nil {
			current.Reclassify.ErrorToWarning = *req.Reclassify.ErrorToWarning
		}
		if req.Reclassify.ErrorToWarningPatterns != nil {
			current.Reclassify.ErrorToWarningPatterns = req.Reclassify.ErrorToWarningPatterns
		}
	}

	// Save updated config
	if err := h.Config.Update(current); err != nil {
		log.Printf("Failed to update config: %v", err)
		http.Error(w, "Failed to save config: "+err.Error(), http.StatusBadRequest)
		return
	}

	// Return updated config (without exposing token)
	response := ConfigResponse{
		ConfigFile: h.Config.GetFilePath(),
	}
	response.Server.Port = current.Server.Port
	response.Ingest.HasAuthToken = current.Ingest.AuthToken != ""
	response.Ingest.ExclusionPatterns = current.Ingest.ExclusionPatterns
	response.Buffer.SizeMB = current.Buffer.SizeMB
	response.Buffer.RetentionDays = current.Buffer.RetentionDays
	response.Buffer.PersistPath = current.Buffer.PersistPath
	response.Buffer.AutoSaveMinutes = current.Buffer.AutoSaveMinutes
	response.Reclassify.InfoToError = current.Reclassify.InfoToError
	response.Reclassify.InfoToErrorPatterns = current.Reclassify.InfoToErrorPatterns
	response.Reclassify.ErrorToWarning = current.Reclassify.ErrorToWarning
	response.Reclassify.ErrorToWarningPatterns = current.Reclassify.ErrorToWarningPatterns

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}
