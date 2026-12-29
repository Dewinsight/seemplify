// Files a new hire uploads with their form: passport photograph, identity
// document, certificates. They are private. Pages get a name and a size, and
// the bytes only through a route that checks who is asking.
const crypto = require('crypto');
const path = require('path');
const storage = require('./onboardingStorageService');

const MAX_FILES_PER_FIELD = 5;
const TYPES = {
  'image/jpeg': { extension: '.jpg', starts: [[0xff, 0xd8, 0xff]] },
  'image/png': { extension: '.png', starts: [[0x89, 0x50, 0x4e, 0x47]] },
  'image/webp': { extension: '.webp', starts: [[0x52, 0x49, 0x46, 0x46]] },
  'application/pdf': { extension: '.pdf', starts: [[0x25, 0x50, 0x44, 0x46]] },
  'application/msword': { extension: '.doc', starts: [[0xd0, 0xcf, 0x11, 0xe0]] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { extension: '.docx', starts: [[0x50, 0x4b, 0x03, 0x04]] }
};
const refuse = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/** Checks what the file is, not only what the browser says it is. */
function assertAcceptable(file, field) {
  const type = TYPES[file?.mimetype];
  const genuine = type?.starts.some((bytes) => bytes.every((byte, index) => file.buffer[index] === byte));
  if (field.type === 'image' && !String(file?.mimetype).startsWith('image/')) throw refuse(400, `${field.label} must be a JPG, PNG or WebP image.`);
  if (!genuine) throw refuse(400, 'Upload a PDF, Word document, JPG, PNG or WebP file.');
  return type;
}

function safeName(name, extension) {
  const base = path.basename(String(name || 'file'), path.extname(String(name || ''))).replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 80) || 'file';
  return `${base}${extension}`;
}

/** Checks a file and keeps it privately. Returns the reference to save. */
async function store(file, field, folder) {
  const type = assertAcceptable(file, field);
  const stored = await storage.uploadBuffer(file.buffer, {
    folder,
    fileName: `${crypto.randomUUID()}${type.extension}`,
    mimeType: file.mimetype,
    resourceType: field.type === 'image' ? 'image' : 'raw',
    isPrivate: true
  });
  stored.originalName = safeName(file.originalname, type.extension);
  return stored;
}

async function addFile({ submission, field, file }) {
  assertAcceptable(file, field);
  const entry = submission.values.find((value) => value.key === field.key);
  if (!entry) throw refuse(400, 'This question is no longer on the form.');
  // A photograph is one picture, so a new one replaces it.
  const kept = field.type === 'image' ? [] : (entry.files || []);
  if (kept.length >= MAX_FILES_PER_FIELD) throw refuse(400, `You can add up to ${MAX_FILES_PER_FIELD} files here.`);
  const stored = await store(file, field, 'onboarding/forms');
  entry.files = [...kept, stored];
  setPreview(entry);
  await submission.save();
  return publicFile(stored, entry.files.length - 1);
}

async function removeFile({ submission, fieldKey, index }) {
  const entry = submission.values.find((value) => value.key === fieldKey);
  if (!entry?.files?.[index]) throw refuse(404, 'File not found');
  entry.files = entry.files.filter((_file, position) => position !== index);
  setPreview(entry);
  await submission.save();
}

function setPreview(entry) {
  entry.valuePreview = entry.files.length ? entry.files.map((file) => file.originalName).join(', ').slice(0, 300) : '';
  entry.updatedAt = new Date();
}

/** What a page may know about a file: never where it is stored. */
function publicFile(file, index) {
  return { index, originalName: file.originalName || 'File', mimeType: file.mimeType || '', bytes: file.bytes || 0 };
}

const sendFile = ({ submission, fieldKey, index, res }) => send(submission?.values?.find((value) => value.key === fieldKey)?.files?.[index], res);

async function send(file, res) {
  if (!file) throw refuse(404, 'File not found');
  const buffer = await storage.downloadBuffer(file);
  // Only pictures and PDFs are shown in the browser; anything else downloads.
  const inline = /^image\/(jpeg|png|webp)$|^application\/pdf$/.test(file.mimeType || '');
  res.set({
    'Content-Type': inline ? file.mimeType : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.originalName || 'file')}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(buffer);
}

module.exports = { addFile, assertAcceptable, publicFile, removeFile, send, sendFile, store };
