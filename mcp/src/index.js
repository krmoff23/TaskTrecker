#!/usr/bin/env node
// MCP server for the team task tracker. Runs over stdio: Claude Desktop, Claude Code
// or any other MCP client starts it as a local process.
//
//   TRACKER_URL       tracker address, default https://taskmanager.blizu.club
//   TRACKER_LOGIN     tracker user the server acts as (optional: without it, read only)
//   TRACKER_PASSWORD  that user's password
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TrackerClient } from './client.js';
import { createServer } from './server.js';

const client = new TrackerClient({
  baseUrl: process.env.TRACKER_URL || 'https://taskmanager.blizu.club',
  login: process.env.TRACKER_LOGIN,
  password: process.env.TRACKER_PASSWORD,
});

await createServer(client).connect(new StdioServerTransport());
// stdout belongs to the MCP protocol, so messages for people go to stderr.
console.error(`tasktracker MCP server: ${client.baseUrl}, ${client.canWrite ? `acting as ${client.login}` : 'read only'}`);
