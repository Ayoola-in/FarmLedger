import { describe, expect, it } from 'vitest';
import { AttachmentError, kindOf, messageText, prepare } from './attachments';

describe('attachments', () => {
  it('knows which files the assistant can read', () => {
    expect(kindOf({ name: 'IMG_1.JPG', type: 'image/jpeg' })).toBe('image');
    expect(kindOf({ name: 'invoice.pdf', type: '' })).toBe('pdf');
    expect(kindOf({ name: 'eggs.csv', type: '' })).toBe('text');
    expect(kindOf({ name: 'notes.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBeNull();
  });

  it('reads PDFs and text files, and refuses others', async () => {
    const pdf = await prepare(new File(['%PDF-1.4'], 'receipt.pdf', { type: 'application/pdf' }));
    expect(pdf).toMatchObject({ kind: 'pdf', file: { mimeType: 'application/pdf', data: btoa('%PDF-1.4') } });
    expect(await prepare(new File(['date,eggs\n2026-12-10,230'], 'eggs.csv', { type: 'text/csv' }))).toEqual({ kind: 'text', name: 'eggs.csv', text: 'date,eggs\n2026-12-10,230' });
    await expect(prepare(new File(['x'], 'song.mp3', { type: 'audio/mpeg' }))).rejects.toBeInstanceOf(AttachmentError);
  });

  it('puts text files in the message and notes files sent without words', () => {
    expect(messageText('Log these', [{ kind: 'text', name: 'eggs.csv', text: 'a,b' }])).toBe('Log these\n\nFile "eggs.csv":\na,b');
    expect(messageText('', [{ kind: 'pdf', name: 'invoice.pdf', file: { name: 'invoice.pdf', mimeType: 'application/pdf', data: '' } }]))
      .toBe('(The farmer sent a file without a message: invoice.pdf.)');
  });
});
