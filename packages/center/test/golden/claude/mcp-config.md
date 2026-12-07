## default (bantou + messenger)
{
  "mcpServers": {
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    }
  }
}
secret env vars (names -> values): {}

## no mcp url: messenger only
{
  "mcpServers": {
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    }
  }
}
secret env vars (names -> values): {}

## memory (http, header value moved to env, X-Agent-Id added)
{
  "mcpServers": {
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    },
    "memory": {
      "type": "http",
      "url": "https://memory.example/mcp",
      "headers": {
        "Authorization": "${BANTOU_MEMORY_SECRET_0}",
        "X-Agent-Id": "${BANTOU_MEMORY_SECRET_1}"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MEMORY_SECRET_0":"Bearer FAKE-MEM-BEARER","BANTOU_MEMORY_SECRET_1":"pm1"}

## memory (stdio with env)
{
  "mcpServers": {
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    },
    "memory": {
      "type": "stdio",
      "command": "mem-server",
      "args": [
        "--x"
      ],
      "env": {
        "MEM_KEY": "${BANTOU_MEMORY_SECRET_0}",
        "FROM_ENV": "${HOST_VAR}"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MEMORY_SECRET_0":"FAKE-MEM-ENV"}

## memory legacy form { url, token, agentId }
{
  "mcpServers": {
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    },
    "memory": {
      "type": "http",
      "url": "https://memory.example/mcp",
      "headers": {
        "Authorization": "${BANTOU_MEMORY_SECRET_0}",
        "X-Agent-Id": "${BANTOU_MEMORY_SECRET_1}"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MEMORY_SECRET_0":"Bearer FAKE-LEGACY-MEM","BANTOU_MEMORY_SECRET_1":"agent-x"}

## user MCP connections (http/sse/stdio/legacy, own + common, skipped, name clash)
{
  "mcpServers": {
    "plain-http": {
      "type": "http",
      "url": "https://http.example/mcp",
      "headers": {
        "Authorization": "${BANTOU_MCP_SECRET_0}",
        "X-Ref": "${USER_REF_VAR}",
        "X-Mixed": "Bearer ${USER_TOKEN}"
      }
    },
    "plain-sse": {
      "type": "sse",
      "url": "https://sse.example/sse",
      "headers": {
        "X-Key": "${BANTOU_MCP_SECRET_1}"
      }
    },
    "plain-stdio": {
      "type": "stdio",
      "command": "node",
      "args": [
        "server.js",
        "--flag"
      ],
      "env": {
        "API_KEY": "${BANTOU_MCP_SECRET_2}",
        "FROM_ENV": "${HOST_VAR}",
        "EMPTY": ""
      }
    },
    "legacy-auth": {
      "type": "http",
      "url": "https://tools.example/mcp",
      "headers": {
        "X-Agent-Id": "pm1",
        "X-Api": "Key ${BANTOU_MCP_SECRET_3}"
      }
    },
    "own-extra": {
      "type": "http",
      "url": "https://extra.example/mcp",
      "headers": {
        "X-Own": "${BANTOU_MCP_SECRET_4}"
      }
    },
    "bantou-coordinator": {
      "type": "http",
      "url": "http://127.0.0.1:7911/mcp",
      "headers": {
        "Authorization": "${BANTOU_MCP_SECRET_5}"
      }
    },
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MCP_SECRET_0":"Bearer FAKE-HTTP-TOKEN","BANTOU_MCP_SECRET_1":"FAKE-SSE-KEY","BANTOU_MCP_SECRET_2":"FAKE-STDIO-KEY","BANTOU_MCP_SECRET_3":"FAKE-LEGACY-SECRET","BANTOU_MCP_SECRET_4":"FAKE-OWN","BANTOU_MCP_SECRET_5":"Bearer FAKE-COORD-KEY"}

## coordinator (statistics session): bantou-coordinator entry
{
  "mcpServers": {
    "bantou-coordinator": {
      "type": "http",
      "url": "http://127.0.0.1:7911/mcp",
      "headers": {
        "Authorization": "${BANTOU_MCP_SECRET_0}"
      }
    },
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MCP_SECRET_0":"Bearer FAKE-COORD-KEY"}

## openspec with schemaSource
{
  "mcpServers": {
    "openspec": {
      "type": "http",
      "url": "http://127.0.0.1:7800/mcp?x=1&schemaSource=http%3A%2F%2F127.0.0.1%3A7000%2Fmcp%2Fschemas"
    },
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    }
  }
}
secret env vars (names -> values): {}

## openspec without schema (host undecided)
{
  "mcpServers": {
    "openspec": {
      "type": "http",
      "url": "http://127.0.0.1:7800/mcp?x=1"
    },
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    }
  }
}
secret env vars (names -> values): {}

## output style + memory + connections + openspec
{
  "mcpServers": {
    "plain-http": {
      "type": "http",
      "url": "https://http.example/mcp",
      "headers": {
        "Authorization": "${BANTOU_MCP_SECRET_0}",
        "X-Ref": "${USER_REF_VAR}",
        "X-Mixed": "Bearer ${USER_TOKEN}"
      }
    },
    "plain-sse": {
      "type": "sse",
      "url": "https://sse.example/sse",
      "headers": {
        "X-Key": "${BANTOU_MCP_SECRET_1}"
      }
    },
    "plain-stdio": {
      "type": "stdio",
      "command": "node",
      "args": [
        "server.js",
        "--flag"
      ],
      "env": {
        "API_KEY": "${BANTOU_MCP_SECRET_2}",
        "FROM_ENV": "${HOST_VAR}",
        "EMPTY": ""
      }
    },
    "legacy-auth": {
      "type": "http",
      "url": "https://tools.example/mcp",
      "headers": {
        "X-Agent-Id": "pm1",
        "X-Api": "Key ${BANTOU_MCP_SECRET_3}"
      }
    },
    "own-extra": {
      "type": "http",
      "url": "https://extra.example/mcp",
      "headers": {
        "X-Own": "${BANTOU_MCP_SECRET_4}"
      }
    },
    "bantou-coordinator": {
      "type": "http",
      "url": "http://127.0.0.1:7911/mcp",
      "headers": {
        "Authorization": "${BANTOU_MCP_SECRET_5}"
      }
    },
    "openspec": {
      "type": "http",
      "url": "http://127.0.0.1:7800/mcp?x=1&schemaSource=http%3A%2F%2F127.0.0.1%3A7000%2Fmcp%2Fschemas"
    },
    "bantou-messenger": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@unagents/messenger@<MESSENGER_VERSION>",
        "mcp"
      ],
      "env": {
        "AGENT_MESSENGER_NAME": "pm1-cap",
        "AGENT_MESSENGER_CLIENT_SPEC": "<MESSENGER_VERSION>"
      }
    },
    "bantou": {
      "type": "http",
      "url": "http://127.0.0.1:4567/mcp/session",
      "headers": {
        "Authorization": "Bearer ${BANTOU_SESSION_TOKEN}",
        "X-Bantou-Session": "pm1"
      }
    },
    "memory": {
      "type": "http",
      "url": "https://memory.example/mcp",
      "headers": {
        "X-Agent-Id": "${BANTOU_MEMORY_SECRET_0}"
      }
    }
  }
}
secret env vars (names -> values): {"BANTOU_MCP_SECRET_0":"Bearer FAKE-HTTP-TOKEN","BANTOU_MCP_SECRET_1":"FAKE-SSE-KEY","BANTOU_MCP_SECRET_2":"FAKE-STDIO-KEY","BANTOU_MCP_SECRET_3":"FAKE-LEGACY-SECRET","BANTOU_MCP_SECRET_4":"FAKE-OWN","BANTOU_MCP_SECRET_5":"Bearer FAKE-COORD-KEY","BANTOU_MEMORY_SECRET_0":"pm1"}
