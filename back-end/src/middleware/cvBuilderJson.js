'use strict';

const express = require('express');
const { BuilderError } = require('../services/cvBuilder/errors');

const BODY_LIMIT = 163840;
const MAX_DEPTH = 8;
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);

function parseJson(text) {
  let position = 0;
  const token = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const whitespace = /[\t\r\n ]*/y;
  const invalid = () => { throw new BuilderError('INVALID_REQUEST'); };
  function skip() {
    whitespace.lastIndex = position;
    whitespace.exec(text);
    position = whitespace.lastIndex;
  }
  function primitive() {
    token.lastIndex = position;
    const match = token.exec(text);
    if (!match) invalid();
    position = token.lastIndex;
    return match[0];
  }
  function consume(character) {
    skip();
    if (text[position] !== character) return false;
    position++;
    return true;
  }
  function value(parentDepth) {
    skip();
    const opening = text[position];
    if (opening !== '{' && opening !== '[') {
      primitive();
      return;
    }
    const depth = parentDepth + 1;
    if (depth > MAX_DEPTH) invalid();
    position++;
    const isObject = opening === '{';
    const closing = isObject ? '}' : ']';
    if (consume(closing)) return;
    const keys = isObject ? new Set() : null;
    do {
      if (isObject) {
        skip();
        if (text[position] !== '"') invalid();
        const key = JSON.parse(primitive());
        if (unsafeKeys.has(key) || keys.has(key) || /[\ud800-\udfff]/u.test(key)) invalid();
        keys.add(key);
        if (!consume(':')) invalid();
      }
      value(depth);
    } while (consume(','));
    if (!consume(closing)) invalid();
  }
  value(0);
  skip();
  if (position !== text.length) invalid();
  return JSON.parse(text);
}

const raw = express.raw({ type: () => true, inflate: false, limit: BODY_LIMIT });
const hasBody = req => req.get('Transfer-Encoding') !== undefined ||
  (req.get('Content-Length') !== undefined && req.get('Content-Length') !== '0');

function jsonBody(req, res, next) {
  const encoding = req.get('Content-Encoding');
  if (encoding !== undefined && encoding.toLowerCase() !== 'identity') {
    return next(new BuilderError('INVALID_REQUEST', undefined, 415));
  }
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(req.get('Content-Type') || '')) {
    return next(new BuilderError('INVALID_REQUEST', undefined, 415));
  }
  return raw(req, res, error => {
    if (error) return next(new BuilderError(error.status === 413 ? 'DOCUMENT_TOO_LARGE' : 'INVALID_REQUEST'));
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new BuilderError('INVALID_REQUEST');
      if (req.body.length > BODY_LIMIT) throw new BuilderError('DOCUMENT_TOO_LARGE');
      req.body = parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(req.body));
      return next();
    } catch (cause) {
      return next(cause instanceof BuilderError ? cause : new BuilderError('INVALID_REQUEST'));
    }
  });
}

function noBody(req, res, next) {
  if (hasBody(req) || (req.get('Content-Encoding') || 'identity').toLowerCase() !== 'identity') {
    return next(new BuilderError('INVALID_REQUEST'));
  }
  return next();
}

module.exports = { jsonBody, noBody, parseJson, BODY_LIMIT };
