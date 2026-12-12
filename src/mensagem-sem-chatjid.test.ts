import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ MENSAGEM DE IPC SEM `chatJid` É APAGADA EM SILÊNCIO.
 *
 * O laço de `src/ipc.ts` só trata quando `data.chatJid && data.text`. Sem
 * `chatJid`, o arquivo atravessa todos os `if` e cai no `fs.unlinkSync`
 * INCONDICIONAL do fim do bloco: apagado sem enviar, sem erro, sem log.
 *
 * Descoberto em 12/12/2026 porque o Thiago perguntou "esse resumo vai pra
 * onde?". A resposta era: lugar nenhum. SEIS scripts tinham o defeito — o
 * resumo semanal, os três relatórios de leitura e o `avisa_grupo` dos dois
 * pipelines de cirurgia. Nenhum tinha sido exercitado ainda, então nada havia
 * falhado visivelmente; o do pós-operatório só não disparou porque as duas
 * cirurgias do dia tinham texto.
 *
 * O pior caso era esse último: o aviso de que um paciente ficou SEM
 * orientação cirúrgica teria sumido calado.
 */
const SCRIPTS = path.join(process.cwd(), 'groups');

function arquivosPython(): string[] {
  const out: string[] = [];
  for (const g of fs.readdirSync(SCRIPTS)) {
    const dir = path.join(SCRIPTS, g, 'scripts');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.py')) out.push(path.join(dir, f));
    }
  }
  return out;
}

describe('todo script que escreve mensagem de IPC informa o destino', () => {
  it('nenhum monta "type": "message" sem chatJid', () => {
    const culpados: string[] = [];
    for (const p of arquivosPython()) {
      const src = fs.readFileSync(p, 'utf-8');
      const codigo = src
        .split('\n')
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');
      if (!codigo.includes('"type": "message"')) continue;
      if (!codigo.includes('"chatJid"')) {
        culpados.push(path.relative(process.cwd(), p));
      }
    }
    expect(
      culpados,
      `sem chatJid, a mensagem é apagada sem enviar e sem log:\n${culpados.join('\n')}`,
    ).toEqual([]);
  });

  // ⛔ A trava do lado do core: é esta condição que torna a ausência fatal.
  // Se um dia ela mudar, o teste acima perde o sentido e alguém tem de saber.
  it('o laço do IPC continua exigindo chatJid', () => {
    const ipc = fs.readFileSync(
      path.join(process.cwd(), 'src/ipc.ts'),
      'utf-8',
    );
    expect(ipc).toContain(
      "data.type === 'message' && data.chatJid && data.text",
    );
  });
});
