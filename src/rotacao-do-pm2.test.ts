import { describe, expect, it } from 'vitest';
import fs from 'fs';

/**
 * O deploy instala e configura a rotação do log do pm2?
 *
 * ⛔ Em 29/12/2026 o `nanoclaw-error.log` estava em **820 MB** e o
 * `nanoclaw-out.log` em 124 MB, numa partição de 20 GB com 3,9 GB livres —
 * 945 MB de ruído do baileys acumulados desde abril, sem nada que apagasse.
 *
 * ⚠️ E não era falta de guarda de disco: o passo `[10/10c]` já podava imagem do
 * docker e já punha teto de 200M no journal. `disco-guarda.sh` simplesmente não
 * menciona pm2 nem `.pm2/logs`. O maior consumidor isolado da partição era o
 * único que ninguém olhava.
 *
 * Disco cheio já deixou o bot surdo, e o formato da falha é o pior deste
 * sistema: paciente escreve, não vira turno, e não há log nem alerta.
 *
 * Este teste existe porque a correção mora em `pm2 set`, que grava em
 * `~/.pm2/module_conf.json` — FORA do repositório. Numa VM nova, ou se alguém
 * tirar o bloco do deploy, ela some sem deixar rastro e o relógio recomeça.
 */
describe('rotação do log do pm2', () => {
  const deploy = fs.readFileSync('scripts/deploy.sh', 'utf-8');

  it('instala o módulo', () => {
    expect(deploy).toMatch(/pm2 install pm2-logrotate/);
  });

  it('põe teto de tamanho, quantas guarda e compressão', () => {
    expect(deploy, 'max_size').toMatch(/pm2 set pm2-logrotate:max_size \d+M/);
    expect(deploy, 'retain').toMatch(/pm2 set pm2-logrotate:retain \d+/);
    expect(deploy, 'compress').toMatch(
      /pm2 set pm2-logrotate:compress true/,
    );
  });

  it('o teto total cabe com folga na partição', () => {
    const tamanho = /pm2-logrotate:max_size (\d+)M/.exec(deploy);
    const quantas = /pm2-logrotate:retain (\d+)/.exec(deploy);
    expect(tamanho, 'max_size não encontrado').toBeTruthy();
    expect(quantas, 'retain não encontrado').toBeTruthy();
    const tetoMb = Number(tamanho![1]) * (Number(quantas![1]) + 1);
    // ⚠️ O teto é por ARQUIVO de log, e são dois (out e error) por processo.
    // 500 MB é o limite em que isto volta a ser o maior consumidor do disco —
    // o estado de 29/12 era 945 MB.
    expect(tetoMb * 2, `teto total ${tetoMb * 2} MB`).toBeLessThan(500);
  });

  it('não é silencioso: uma falha do install não derruba o deploy, mas avisa', () => {
    // O deploy roda com `set -e`. Um `pm2 install` que falhe não pode matar um
    // deploy que, afora o log, está bom — mas também não pode sumir.
    const linha = deploy
      .split('\n')
      .find((l) => l.includes('pm2 install pm2-logrotate'));
    expect(linha, 'linha do install').toBeTruthy();
    expect(linha, 'precisa de `|| echo` para não morrer calado').toMatch(
      /\|\|\s*echo/,
    );
  });

  it('roda ANTES do restart, para o módulo já valer na subida', () => {
    const iRot = deploy.indexOf('pm2 install pm2-logrotate');
    const iRestart = deploy.indexOf('pm2 startOrRestart');
    expect(iRot).toBeGreaterThan(-1);
    expect(iRestart).toBeGreaterThan(-1);
    expect(iRot, 'a rotação tem de vir antes do restart').toBeLessThan(
      iRestart,
    );
  });
});
