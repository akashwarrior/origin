/** The pages of Settings, in nav order and grouped as the sidebar shows them; each is /settings/<id>. */
export const SETTINGS_SECTIONS = [
  { id: "general", title: "General", group: "Personal" },
  { id: "usage", title: "Usage", group: "Personal" },
  { id: "agent", title: "Agent", group: "Workspace" },
  { id: "memory", title: "Memory", group: "Workspace" },
  { id: "github", title: "GitHub", group: "Workspace" },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];
