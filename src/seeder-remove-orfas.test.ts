import fs from 'fs';
import path from 'path';

import Database from 'better-sqlite3';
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
  // ⚠️ A primeira versão disto casava `stale…DELETE` dentro de 400 caracteres
  // e quebrou assim que um comentário entrou no meio — teste que depende de
  // distância no arquivo. O que importa é que cada conjunto semeado tenha o
  // seu conjunto de órfãs calculado e apagado, e isso se verifica por nome.
  it('cada conjunto semeado calcula as suas órfãs', () => {
    for (const nome of ['stale', 'staleMarina']) {
      expect(FONTE, `${nome} não é calculado`).toMatch(
        new RegExp(`const ${nome} = \\[\\.\\.\\.\\w+\\]\\.filter`),
      );
      expect(FONTE, `${nome} não é usado para apagar`).toMatch(
        new RegExp(`for \\(const id of ${nome}\\)`),
      );
    }
  });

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

  /**
   * ⛔ OS LOGS ANTES DA TASK. `task_run_logs.task_id` tem FOREIGN KEY para
   * `scheduled_tasks(id)`: apagar só a task dá SQLITE_CONSTRAINT_FOREIGNKEY e
   * DERRUBA O DEPLOY no passo de semeadura — foi o que aconteceu em
   * 11/12/2026, na primeira vez que uma remoção encontrou uma cron que já
   * tinha rodado. O bloco `flago-%` carregava a mesma falha havia meses e
   * nunca disparou, só porque nenhuma removida tinha histórico.
   */
  //
  // ⚠️ A primeira versão olhava se a string 'DELETE FROM task_run_logs'
  // aparecia no bloco — e passou verde com a CHAMADA removida, porque o
  // `db.prepare(...)` continuava lá. Verificar menção não é verificar
  // execução. Agora olha o CORPO DO LAÇO, que é onde o apagar acontece.
  it('cada laço de remoção executa os dois deletes, logs primeiro', () => {
    const lacos = [...FONTE.matchAll(/for \(const id of \w+\) \{([^}]*)\}/g)]
      .map((m) => m[1])
      .filter((corpo) => corpo.includes('.run(id)'));
    expect(lacos.length, 'esperava um laço de remoção por bloco').toBe(2);
    for (const corpo of lacos) {
      const chamadas = [...corpo.matchAll(/(\w+)\.run\(id\)/g)].map(
        (m) => m[1],
      );
      expect(chamadas.length, `só ${chamadas.length} delete: ${corpo}`).toBe(2);
      expect(
        chamadas[0].toLowerCase(),
        'o primeiro delete tem de ser o dos logs',
      ).toContain('log');
    }
  });

  // E a prova de que a ordem importa de verdade, não por superstição.
  it('a ordem inversa realmente estoura a foreign key', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE scheduled_tasks (id TEXT PRIMARY KEY);
      CREATE TABLE task_run_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES scheduled_tasks(id)
      );
    `);
    const semear = () => {
      db.exec("DELETE FROM task_run_logs; DELETE FROM scheduled_tasks");
      db.prepare('INSERT INTO scheduled_tasks (id) VALUES (?)').run('x');
      db.prepare('INSERT INTO task_run_logs (task_id) VALUES (?)').run('x');
    };

    semear();
    expect(() =>
      db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run('x'),
    ).toThrow(/FOREIGN KEY/i);

    semear();
    expect(() => {
      db.prepare('DELETE FROM task_run_logs WHERE task_id = ?').run('x');
      db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run('x');
    }).not.toThrow();
    db.close();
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
