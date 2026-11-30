'use strict';
function visibleText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '')
    .replace(/&#(x[0-9a-f]+|\d+);?/gi, (_, n) => {
      const code = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&(nbsp|ensp|emsp|thinsp|zwnj|zwj|zerowidthspace);/gi, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '').trim();
}
// District's published description guidelines exclude booking metadata and
// contact/redirect information. Keep those in the dedicated provider fields.
function descriptionLines(value) {
  return visibleText(String(value || '').replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n'))
    .split(/\r?\n/).map(s => s.replace(/\*\*/g, '').trim()).filter(Boolean);
}
function prohibitedLine(line) {
  return /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:in|com|org|net|co)\b|[\w.+-]+@[\w.-]+|(?:^|\s)[@#]\w)/i.test(line)
    || /(?:\+?\d[\d\s().-]{7,}\d)/.test(line)
    || /(?:₹|\b(?:INR|Rs\.?)\s*\d|\b(?:date|time|venue|contact|phone|whatsapp|call|book|tickets?|stag|couple|bank|upi)\s*:|\b(?:get|book|buy)\s+(?:your\s+)?(?:tickets?|tables?|guest\s*list)|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\b)/i.test(line);
}
function cleanDescription(value) {
  return descriptionLines(value).filter(line => !prohibitedLine(line)).join('\n\n');
}
module.exports = { visibleText, cleanDescription, descriptionLines, prohibitedLine };
