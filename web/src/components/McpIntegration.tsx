import { CopyIcon, RobotIcon, WarningIcon } from '@phosphor-icons/react';

const MCP_TOOLS = ['query_logs', 'get_stats'];

export function McpIntegration() {
  const endpoint = `${window.location.origin}/mcp`;

  return (
    <div className="flex items-start gap-3">
      <span className="text-kumo-brand mt-0.5 flex-shrink-0">
        <RobotIcon size={20} />
      </span>
      <div className="flex-1 min-w-0 space-y-4">
        <div>
          <p className="text-sm font-medium text-kumo-default">MCP Server available</p>
          <p className="text-xs text-kumo-subtle mt-0.5">
            Connect any MCP-compatible AI client to query logs and stats programmatically.
            Uses Streamable HTTP transport (protocol 2025-03-26).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <code className="flex-1 text-xs bg-kumo-fill rounded px-3 py-1.5 font-mono text-kumo-default truncate">
            {endpoint}
          </code>
          <button
            onClick={() => navigator.clipboard?.writeText(endpoint)}
            className="flex-shrink-0 text-kumo-subtle hover:text-kumo-default transition-colors"
            aria-label="Copy MCP endpoint URL"
            title="Copy to clipboard"
          >
            <CopyIcon size={14} />
          </button>
        </div>

        <div className="space-y-1">
          <p className="text-xs text-kumo-subtle font-medium uppercase tracking-wide">Available tools</p>
          <div className="flex flex-wrap gap-2">
            {MCP_TOOLS.map(tool => (
              <span key={tool} className="text-xs font-mono bg-kumo-fill rounded px-2 py-0.5 text-kumo-default">
                {tool}
              </span>
            ))}
          </div>
        </div>

        <div className="flex items-start gap-1.5 text-xs text-kumo-subtle border-t border-kumo-line pt-3">
          <WarningIcon size={13} className="flex-shrink-0 mt-0.5" />
          <span>
            No authentication is required on this endpoint. Restrict network access
            if running in a shared or public environment.
          </span>
        </div>
      </div>
    </div>
  );
}
