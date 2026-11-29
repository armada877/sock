import type { Server } from "node:http";

export type Endpoint = { socketPath: string } | { host: string; port: number };

export function isAllowed(method: string, url: string): boolean;
export function parseEndpoint(text: string): Endpoint;
export function makeServer(upstreamEndpoint: Endpoint, llmPort: string | undefined): Server;
export function listen(server: Server, endpoint: Endpoint): void;
