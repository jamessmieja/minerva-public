// Every /api/<name> request lands here (one Vercel function for all routes).
// <name> is kebab-case in the URL (/api/set-roles) and camelCase in the handlers (setRoles).
import { api } from './_api.js';

const camel = s => String(s || '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export default (req, res) => api.handle(camel(req.query && req.query.name), req, res);
