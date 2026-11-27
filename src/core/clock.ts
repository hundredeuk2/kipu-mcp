// Time and the project's settings, as things the services are given rather than reach for: a test passes a fixed
// clock or another home folder, and nothing else changes.

import { projectScope, type ProjectScope } from "./scope.ts";

export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

/** Which sessions are this project's, and which are a person's. Re-read on every call, like the records. */
export interface ScopeSource {
  scope(): ProjectScope;
}

export class ProjectScopeSource implements ScopeSource {
  readonly #root: string;
  readonly #home: string | undefined;

  constructor(root: string, home?: string) {
    this.#root = root;
    this.#home = home;
  }

  scope(): ProjectScope {
    return projectScope(this.#root, this.#home !== undefined ? { home: this.#home } : {});
  }
}
