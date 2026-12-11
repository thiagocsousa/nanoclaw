import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ TIRAR UMA CRON DO SEEDER TEM DE TIRÁ-LA DO BANCO.
 *
 * `seed-crons.mjs` é a fonte da verdade — `deploy.sh` o roda a cada deploy e
 * sobrescreve o que estiver no banco. Só que, até 11/12/2026, o bloco
 * `flago-%` removia as órfãs e o bloco `marina-%` NÃO: apagar uma entrada da
 * lista deixava a linha viva em `scheduled_tasks`, com `status='active'`, e a
 * tarefa disparava para sempre.
 *
 * É a forma de erro mais cara deste arquivo, porque é silenciosa nos dois
 * sentidos: quem remove acha que removeu, e o log não acusa nada — a cron
 * simplesmente continua rodando com o script antigo. Descoberto ao remover a
 * `marina-danfse`, cuja fila estava vazia desde 06/10.
 */
const FONTE = fs.readFileSync(
  path.join(process.cwd(), 'scripts/seed-crons.mjs'),
  'utf-8',
);

describe('o seeder remove as crons órfãs', () => {
  // Cada prefixo semeado precisa do seu DELETE. Se um bloco novo entrar sem
  // remoção, este teste não o pega — por isso o segundo teste conta os blocos.
  it.each(['flago', 'marina'])(
    'o bloco %s apaga do banco o que saiu da lista',
    (prefixo) => {
      const stale = new RegExp(
        `stale${prefixo === 'flago' ? '\\b' : 'Marina'}[\\s\\S]{0,400}?DELETE FROM scheduled_tasks`,
        'i',
      );
      expect(FONTE).toMatch(stale);
    },
  );

  it('todo conjunto semeado tem uma remoção correspondente', () => {
    // Um `existing*` é um conjunto lido do banco para comparar com a lista.
    const conjuntos = [...FONTE.matchAll(/const (existing\w*) = new Set\(/g)]
      .map((m) => m[1])
      .filter((n) => n.toLowerCase().includes('marina') || n === 'existing');
    expect(conjuntos.length).toBeGreaterThanOrEqual(2);
    const deletes = FONTE.match(/DELETE FROM scheduled_tasks WHERE id = \?/g);
    expect(
      deletes?.length,
      `${conjuntos.length} conjuntos semeados, ${deletes?.length ?? 0} DELETE`,
    ).toBe(conjuntos.length);
  });

  // A cron do DANFSE saiu em 11/12/2026: o PDF nasce dentro da emissão, do XML
  // que ela já recebe. O SCRIPT fica — é o único caminho se uma nota algum dia
  // precisar do portal.
  it('a cron do DANFSE saiu, mas o script continua no repositório', () => {
    expect(FONTE).not.toMatch(/id:\s*'marina-danfse'/);
    expect(FONTE).not.toContain('nfse_danfse_pipeline.py');
    expect(
      fs.existsSync(
        path.join(
          process.cwd(),
          'groups/whatsapp_atendimento-dra-marina/scripts/nfse_danfse_pipeline.py',
        ),
      ),
    ).toBe(true);
  });
});
