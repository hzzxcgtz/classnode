import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PresentationMedia } from './presentation-media.js';

export const presentationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const serverRoot = fileURLToPath(new URL('../../', import.meta.url));

export interface PresentationRecord {
  id: string;
  name: string;
  createdAt: string;
  revision?: string;
  linkedMedia: PresentationMedia[];
}

export function presentationRoot(dataRoot = process.env.CLASSNODE_DATA_DIR || serverRoot): string {
  return path.resolve(dataRoot, 'presentations');
}

async function directories(root: string) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.isDirectory() && presentationIdPattern.test(entry.name)).map(entry => entry.name);
}

export async function readPresentation(directory: string): Promise<PresentationRecord | null> {
  try {
    const deck = JSON.parse(await fs.readFile(path.join(directory, 'presentation.json'), 'utf8')) as PresentationRecord;
    if (deck.id !== path.basename(directory) || !/\.pptx?$/i.test(deck.name)) return null;
    if (deck.revision !== undefined && !presentationIdPattern.test(deck.revision)) return null;
    return deck;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function readCollection(root: string) {
  const entries = await directories(root);
  const decks = await Promise.all(entries.map(async id => {
    const directory = path.join(root, id);
    const deck = await readPresentation(directory);
    return deck && { deck, directory };
  }));
  return decks.filter(item => item !== null).sort((a, b) => b.deck.createdAt.localeCompare(a.deck.createdAt));
}

export async function listPresentations(root: string) {
  const collections = ['library', ...await directories(root)];
  const items = (await Promise.all(collections.map(name => readCollection(path.join(root, name))))).flat();
  return [...new Map(items.map(item => [item.deck.id, item])).values()]
    .sort((a, b) => b.deck.createdAt.localeCompare(a.deck.createdAt));
}

export async function findPresentation(id: string, root = presentationRoot()) {
  if (!presentationIdPattern.test(id)) return null;
  const libraryDirectory = path.join(root, 'library', id);
  const managed = await readPresentation(libraryDirectory);
  if (managed) return { deck: managed, directory: libraryDirectory };
  for (const classroomId of await directories(root)) {
    const directory = path.join(root, classroomId, id);
    const deck = await readPresentation(directory);
    if (deck) return { deck, directory };
  }
  return null;
}

export async function legacyClassroomPresentation(classroomId: string, root = presentationRoot()) {
  if (!presentationIdPattern.test(classroomId)) return null;
  const [latest] = await readCollection(path.join(root, classroomId));
  return latest?.deck.id ?? null;
}

const deckMutations = new Map<string, Promise<unknown>>();

export async function withPresentationMutation<T>(id: string, action: () => Promise<T>): Promise<T> {
  const previous = deckMutations.get(id) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(action);
  deckMutations.set(id, pending);
  try {
    return await pending;
  } finally {
    if (deckMutations.get(id) === pending) deckMutations.delete(id);
  }
}
