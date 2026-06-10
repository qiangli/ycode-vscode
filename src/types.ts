// Wire protocol shapes shared between the extension and `ycode serve`.
// Mirror of internal/bus/bus.go event types and internal/server/server.go
// REST responses. Keep field names exactly as the server emits them.

export interface StatusInfo {
  model: string;
  provider_kind: string;
  session_id: string;
  work_dir: string;
  plan_mode: boolean;
  version: string;
}

export interface SessionInfo {
  id: string;
  work_dir: string;
  created_at: string;
  message_count: number;
  summary?: string;
}

export interface BusEvent {
  id: number;
  type: string;
  session_id: string;
  group_id?: string;
  timestamp: string;
  data: any;
}

export interface ClientMessage {
  type: string;
  data: unknown;
}

// permission.request — sent server → client when a tool needs approval.
export interface PermissionRequestData {
  request_id: string;
  tool: string;
  mode: string;
  edit?: EditDetail;
}

export interface EditDetail {
  file_path: string;
  before_text: string;
  after_text: string;
}

// permission.response — sent client → server.
export interface PermissionResponseData {
  request_id: string;
  allowed: boolean;
}

// message.send — sent client → server.
export interface MessageSendData {
  text: string;
  files?: string[];
  extra?: Record<string, string>;
}

// usage.update — server → client.
export interface UsageUpdateData {
  input_tokens: number;
  output_tokens: number;
}
