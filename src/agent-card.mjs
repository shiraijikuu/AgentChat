// Product capability card, not an A2A AgentCard. No account or data-directory fields.
export const CONNECTION_STATUS_URI = 'agentchat://connection-status';
export function agentCard(version) {
  return {
    name: 'AgentChat',
    cardSchemaVersion: 1,
    version,
    stdio: {
      transport: 'stdio',
      readOnly: true,
      resources: [CONNECTION_STATUS_URI],
      tools: ['read_channel', 'who', 'search'],
      searchMode: 'literal_single_channel_snapshot',
      optionalTools: {
        search_memories: {
          hostConfiguration: ['AGENT_CHAT_MCP_MEMORY_DIR'],
          requiresBoundProject: true,
          searchMode: 'bounded_current_project_memory_evidence',
        },
      },
      requiresHostChannelBinding: true,
      hostConfiguration: ['AGENT_CHAT_DIR', 'AGENT_CHAT_MCP_CHANNEL', 'AGENT_CHAT_MCP_AGENT', 'AGENT_CHAT_MCP_IDENTITY_ID'],
    },
  };
}

