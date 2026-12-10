import { useQueue, runQueue } from './renderQueue';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

// Handy for debugging from DevTools and for the automated UI test (scripts/e2e.mjs)
import { useStore } from './store';
import { exportProject } from './engine/exporter';
import { createSocialVersion } from './socialVersion';
import { freezeFrame, reverseClip, stabilizeClip, exportStill, detectSceneCuts, removeSilences } from './tools';
import { getEngine } from './engine/preview';
import { GLRenderer } from './engine/gl';
import { defaultGrade, defaultTransform } from './model';
(window as any).__myvideo = { useStore, exportProject, freezeFrame, reverseClip, stabilizeClip, exportStill, detectSceneCuts, removeSilences, createSocialVersion, getEngine, GLRenderer, defaultGrade, defaultTransform, useQueue, runQueue };
