/**
 * The model of late trains, on its own so that it is only fetched when it is imported.
 * The development server cannot import a JSON file on demand, only a module that does.
 */

import model from '../data/likely-late.json' with { type: 'json' };
import type { LateModel } from './likely-late.ts';

export const lateModel = model as unknown as LateModel;
