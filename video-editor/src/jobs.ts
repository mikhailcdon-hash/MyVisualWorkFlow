// Progress of the running smart-edit analysis (scene cuts, silences), shown in
// the timeline toolbar. Kept out of the main store: it changes many times per
// second and is never part of the project or its undo history.
import { create } from 'zustand';

export interface AnalysisJob { id: string; label: string; progress: number }

export const useJobs = create<{ job: AnalysisJob | null }>(() => ({ job: null }));
