// Imports the package by its own name, like zod's tests (`import * as z from "zod/v4"`).
import { add } from 'fixture-shop';

if (add(1, 2) !== 3) throw new Error('add is broken');
