// Connector framework — a small registry.
// - local-file: WORKING. Upload/paste a .txt/.md file; it is ingested as a
//   document into the memory store (source "connector:local-file").
// - google-drive / notion: OAuth-ready STUBS. They are labelled
//   "Needs credentials — not connected" and their Connect action only
//   explains which credential is required. No live connection is faked
//   and no real tokens are ever stored.
export type ConnectorStatus = "working" | "needs-credentials";

export interface ConnectorDef {
  id: string;
  name: string;
  description: string;
  status: ConnectorStatus;
  /** What a user would need to supply before this can connect. */
  credentialNeeded?: string;
}

export const CONNECTORS: ConnectorDef[] = [
  {
    id: "local-file",
    name: "Local files (.txt / .md)",
    description:
      "Upload a .txt or .md file (or paste its text) and it is ingested as a document into your memory store, searchable alongside memories.",
    status: "working",
  },
  {
    id: "google-drive",
    name: "Google Drive",
    description:
      "Read documents from Google Drive and ingest them as memory documents.",
    status: "needs-credentials",
    credentialNeeded:
      "A Google Cloud OAuth client (client ID + client secret) with the Drive API enabled, plus a user OAuth grant for drive.readonly. No credentials are configured on this demo server.",
  },
  {
    id: "notion",
    name: "Notion",
    description:
      "Read pages from a Notion workspace and ingest them as memory documents.",
    status: "needs-credentials",
    credentialNeeded:
      "A Notion internal integration token with read access to the pages you want to sync (share each page with the integration). No token is configured on this demo server.",
  },
];

export function getConnector(id: string): ConnectorDef | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

/** What the Connect button does for a stub connector: explain, don't fake. */
export function stubConnectMessage(connector: ConnectorDef): string {
  return (
    `${connector.name} is not connected. ${connector.credentialNeeded ?? ""} ` +
    `Set it up in your environment first — this demo never stores real tokens and never pretends to be connected.`
  );
}
