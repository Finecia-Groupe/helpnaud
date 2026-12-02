/* HelpNaud.ai — exécution d'une tâche IA (Netlify BACKGROUND function : le suffixe « -background » est obligatoire ; jusqu'à 15 min).
 * Appelée par ai-task-tick (planifiée) ou ai-task-api (« Exécuter maintenant ») avec l'en-tête x-task-secret = AI_TASK_SECRET. */
'use strict';
const T = require('./ai-task-lib.js');
exports.handler = async function (event) {
  const secret = process.env.AI_TASK_SECRET || '', h = (event && event.headers) || {};
  if (!secret || (h['x-task-secret'] || '') !== secret) return { statusCode: 403, body: '' };
  let id = ''; try { id = String(JSON.parse(event.body || '{}').run_id || ''); } catch (e) {}
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { statusCode: 400, body: '' };
  await T.execute(id);
  return { statusCode: 200, body: '' };
};
