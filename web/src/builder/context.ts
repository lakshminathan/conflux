import { createContext } from 'react';
import type { Connection, DataModel, ValidationIssue } from '@conflux/shared';

export interface NodeChip {
  rows: number;
  from: 'preview' | 'run';
  error?: string;
  /** From a preview computed before the pipeline's logic last changed. */
  stale?: boolean;
}

export interface BuilderContextValue {
  issuesByNode: Record<string, ValidationIssue[]>;
  chips: Record<string, NodeChip>;
  connections: Connection[];
  models: DataModel[];
}

/** Canvas decorations travel by context so they never churn node data (which is the draft). */
export const BuilderContext = createContext<BuilderContextValue>({ issuesByNode: {}, chips: {}, connections: [], models: [] });
