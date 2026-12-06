// Imports the name the entry point gives it.
import { makeWidget } from '../src/widgets';

if (makeWidget('a') !== '[a]') throw new Error('makeWidget is broken');
