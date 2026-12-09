import { existsSync, readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ O BANCO NÃO É A FONTE DA VERDADE DAS CRONS — `scripts/seed-crons.mjs` é, e
 * o `deploy.sh` o roda em TODO deploy, sobrescrevendo `script`, `prompt`,
 * `schedule_value` e `context_mode` da linha.
 *
 * Em 04/12/2026 eu renomeei um script de pipeline e troquei o nome direto no
 * `scheduled_tasks`, conferi a linha e declarei feito. O deploy do dia seguinte
 * reverteu para o nome antigo. Ninguém teria visto: script inexistente é
 * "script error" para o agent-runner, que trata como "não acordar o agente" —
 * exatamente a falha silenciosa que o pipeline tinha acabado de deixar.
 *
 * Este teste existe para que renomear um script de pipeline quebre AQUI, antes
 * do deploy, em vez de no cron do dia seguinte.
 */
const RAIZ = path.join(import.meta.dirname, '..');
const SEEDER = path.join(RAIZ, 'scripts', 'seed-crons.mjs');

type Cron = { id: string; folder: string; script: string };

/** Lê os blocos de MARINA_CRONS sem executar o seeder (importar ele SEMEIA). */
function cronsDoSeeder(): Cron[] {
  const src = readFileSync(SEEDER, 'utf-8');
  const ini = src.indexOf('const MARINA_CRONS');
  expect(ini, 'MARINA_CRONS não encontrado no seeder').toBeGreaterThan(-1);
  const corpo = src.slice(ini, src.indexOf('\n];', ini));

  const crons: Cron[] = [];
  for (const bloco of corpo.split(/\n  \{\n/).slice(1)) {
    const id = bloco.match(/\bid:\s*'([^']+)'/)?.[1];
    const folder = bloco.match(/\bgroup_folder:\s*'([^']+)'/)?.[1];
    const script = bloco.match(/\bscript:\s*'([^']+)'/)?.[1];
    if (id && folder && script) crons.push({ id, folder, script });
  }
  return crons;
}

describe('crons da clínica', () => {
  const crons = cronsDoSeeder();

  it('o seeder foi lido de verdade', () => {
    // Sem isto, um regex que para de casar faz o teste passar com zero crons —
    // verde por não ter olhado nada.
    expect(crons.length).toBeGreaterThanOrEqual(10);
  });

  it('todo script referenciado existe na pasta do grupo', () => {
    const faltando: string[] = [];
    for (const c of crons) {
      // ⚠️ `.split()[0]` tira os ARGUMENTOS. Sem isso a guarda procurava um
      // arquivo chamado `sla_monitor.py --minutos 10` e caía — falso positivo
      // que apareceu em 09/12/2026, na primeira cron desta lista a ganhar um
      // parâmetro. A guarda é sobre o script existir, não sobre como é chamado.
      const arquivo = c.script
        .replace(/^python3\s+\/workspace\/group\//, '')
        .split(/\s+/)[0];
      expect(arquivo, `${c.id}: script fora de /workspace/group`).not.toContain(
        'workspace',
      );
      const caminho = path.join(RAIZ, 'groups', c.folder, arquivo);
      if (!existsSync(caminho)) faltando.push(`${c.id} -> ${arquivo}`);
    }
    expect(faltando).toEqual([]);
  });

  it('nenhuma cron ainda aponta para os nomes antigos do iClinic', () => {
    // Os dois renomeados em 04–05/12/2026, na virada para CNN + envio próprio.
    for (const c of crons) {
      expect(c.script, c.id).not.toContain('iclinic_retorno_anual');
      expect(c.script, c.id).not.toContain('iclinic_agenda_hoje');
    }
  });
});
