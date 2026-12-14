/**
 * The limits every answer to Field Companion keeps: a list says at most
 * twenty things and how many more there are; a line is at most 300
 * characters. Links go to the web app, where the whole of it is.
 */

import { readEnv } from '@realytica/agents';
import { cockpitPath, type CockpitPathExtra, type ProjectCockpitPane } from '@realytica/shared';

export const FC_LIST_MOST = 20;
export const FC_LINE_MOST = 300;
/** A person's projects, on `me` and `identify`: Field Companion reads at most 200, so the rest are counted in `more`. */
export const FC_PROJECTS_MOST = 200;

/** A line cut to its limit, with an ellipsis where it was cut. */
export function clip(text: string | undefined, most = FC_LINE_MOST): string {
  const kept = (text ?? '').replace(/\s+/g, ' ').trim();
  return kept.length <= most ? kept : `${kept.slice(0, most - 1).trimEnd()}…`;
}

/** A list cut to twenty, and `more` where some were left off. */
export function capped<T>(items: readonly T[], most = FC_LIST_MOST): { items: T[]; more?: number } {
  return { items: items.slice(0, most), ...(items.length > most ? { more: items.length - most } : {}) };
}

function appBase(): string {
  return readEnv('APP_URL')?.replace(/\/+$/, '') ?? 'https://realytica.gnanalytica.com';
}

/** The web app's address of a page of a project. */
export function projectUrl(projectId: string, pane?: ProjectCockpitPane, extra?: CockpitPathExtra): string {
  return `${appBase()}${pane ? cockpitPath(projectId, pane, extra) : `/projects/${projectId}`}`;
}

/** The web app's address of a path that is not one project's. */
export function appUrl(path: string): string {
  return `${appBase()}${path}`;
}
