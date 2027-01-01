import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: { vaults: vi.fn(), concepts: vi.fn(), setAttributes: vi.fn(), setRecallAttributes: vi.fn() } }));

import { api } from '../api/client';
import type { Concept } from '../types';
import { recallAttributes, startingAttributes } from './attributeSetting';
import { RECALL_STORAGE_KEY, recallSetting } from './recallSetting';
import { THEME_STORAGE_KEY, themeSetting } from './themeSetting';
import { WorkspaceSettings } from './WorkspaceSettings';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.removeItem(RECALL_STORAGE_KEY); recallSetting.reload(); localStorage.removeItem(THEME_STORAGE_KEY); themeSetting.reload(); });

beforeEach(() => {
  startingAttributes.set([]);
  recallAttributes.set([]);
  vi.mocked(api.setRecallAttributes).mockReset().mockResolvedValue({ id: 1, name: 'Study', sort_order: 0 });
  vi.mocked(api.vaults).mockResolvedValue([{ id: 1, name: 'Study', sort_order: 0, attributes: [] }]);
  vi.mocked(api.concepts).mockResolvedValue([{ id: 1, name: 'Heap', attributes: [{ label: 'exam', value: 'likely' }] } as Concept]);
  vi.mocked(api.setAttributes).mockReset().mockResolvedValue({ id: 1, name: 'Study', sort_order: 0 });
});

describe('Settings', () => {
  it('keeps the attributes new concepts start with: any names, saved on leaving the box', async () => {
    render(<WorkspaceSettings onClose={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Attributes' });
    expect(box).toHaveValue(''); // none are built in
    expect(await screen.findByText('Also used in this notebook: exam')).toBeInTheDocument();

    fireEvent.change(box, { target: { value: ' in my words \n\nExam\nfails when?\nexam' } });
    await act(async () => { fireEvent.blur(box); });
    expect(vi.mocked(api.setAttributes).mock.calls).toEqual([[1, ['in my words', 'Exam', 'fails when?']]]);
    expect(startingAttributes.get()).toEqual(['in my words', 'Exam', 'fails when?']);
    expect(box).toHaveValue('in my words\nExam\nfails when?');
    expect(screen.queryByText(/Also used/)).not.toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'std::vector' } });
    await act(async () => { fireEvent.blur(box); });
    expect(screen.getByRole('alert')).toHaveTextContent('“std::vector” can\'t be an attribute');
    expect(api.setAttributes).toHaveBeenCalledTimes(1);
  });

  it('saves them too when Settings closes with the cursor still in the box', async () => {
    const { unmount } = render(<WorkspaceSettings onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Attributes' }), { target: { value: 'question' } });
    await act(async () => { unmount(); });
    expect(vi.mocked(api.setAttributes).mock.calls).toEqual([[1, ['question']]]);
  });

  it('keeps memory recall off by default and remembers when it is turned on', () => {
    render(<WorkspaceSettings onClose={vi.fn()} />);
    const toggle = screen.getByRole('switch', { name: /Memory recall/ });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(localStorage.getItem(RECALL_STORAGE_KEY)).toBe('true');

    recallSetting.reload(); // as a fresh page load would
    expect(recallSetting.get()).toBe(true);
  });

  it('lists the notebook’s attributes to be asked about while recall is on, and saves each tick', async () => {
    vi.mocked(api.vaults).mockResolvedValue([{ id: 1, name: 'Study', sort_order: 0, attributes: ['question'], recall_attributes: ['old one'] }]);
    render(<WorkspaceSettings onClose={vi.fn()} />);
    expect(screen.queryByRole('group', { name: 'Ask about' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Memory recall/ }));

    const group = screen.getByRole('group', { name: 'Ask about' });
    const exam = await screen.findByRole('checkbox', { name: 'exam' });
    await screen.findByRole('checkbox', { name: 'question' });
    expect([...group.querySelectorAll('label')].map((label) => label.textContent)).toEqual(['question', 'exam', 'old one']);
    expect(exam).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'old one' })).toBeChecked();

    await act(async () => { fireEvent.click(exam); });
    expect(api.setRecallAttributes).toHaveBeenLastCalledWith(1, ['old one', 'exam']);
    expect(exam).toBeChecked();
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'old one' })); });
    expect(api.setRecallAttributes).toHaveBeenLastCalledWith(1, ['exam']);

    vi.mocked(api.setRecallAttributes).mockRejectedValueOnce(new Error('Could not reach the local API'));
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'question' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not reach the local API');
    expect(screen.getByRole('checkbox', { name: 'question' })).not.toBeChecked(); // shows what is really saved
    expect(recallAttributes.get()).toEqual(['exam']);
  });

  it('is dark until the light version is turned on, and remembers it', () => {
    render(<WorkspaceSettings onClose={vi.fn()} />);
    const toggle = screen.getByRole('switch', { name: /Light version/ });
    expect(toggle).not.toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    themeSetting.reload(); // as a fresh page load would
    expect(themeSetting.get()).toBe('light');

    fireEvent.click(toggle);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('gives every colour used in the styles a value in both versions', async () => {
    // @ts-expect-error -- the app has no Node types; the tests run in Node
    const { readFileSync } = await import('node:fs');
    const css = (readFileSync('src/index.css', 'utf8') as string).replace(/\r/g, '');
    const names = (block: string) => new Set([...block.matchAll(/--([\w-]+):/g)].map((match) => match[1]));
    const at = css.indexOf(':root {\n  --scheme');
    const lightAt = css.indexOf(":root[data-theme='light'] {");
    const dark = names(css.slice(at, css.indexOf('}', at)));
    const light = names(css.slice(lightAt, css.indexOf('}', lightAt)));
    expect(dark.size).toBeGreaterThan(100);
    expect([...light].sort()).toEqual([...dark].sort());
    // Nothing after the palettes brings a colour of its own.
    const rest = css.slice(css.indexOf('}', lightAt));
    expect(rest.match(/(?<![-\w&])#[0-9a-fA-F]{3,8}\b(?=[^{}]*[;}])|rgba\(/g) ?? []).toEqual([]);
  });

  it('still applies the setting for this visit when the browser cannot save it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<WorkspaceSettings onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('switch', { name: /Memory recall/ }));
    expect(screen.getByRole('switch', { name: /Memory recall/ })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('could not save');
  });
});
