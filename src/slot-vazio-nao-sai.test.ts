import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ SLOT VAZIO NÃO PODE SAIR PARA PACIENTE.
 *
 * Em 11/12/2026 duas pacientes recém-operadas de LASIK receberam:
 *
 *   "Se sentir *dor forte* ou perceber que a *visão piorou*, mande uma
 *    mensagem direto para ela: **."
 *
 * O slot `{telefone_medica}` renderizou vazio porque `TELEFONE_MEDICA` estava
 * no `.env` do HOST e não em `FORWARDED_ENV_VARS` — o container nunca viu a
 * variável. Uma mensagem que manda o paciente procurar a médica sem dizer
 * como é pior que não mandar nada.
 *
 * Dois erros meus, e o segundo é o que importa: eu tinha um guarda
 * (`if t else ""`) que cobria a linha de contato ANEXADA, mas o telefone
 * também é slot DENTRO do corpo, onde o guarda nunca passou. Degradar em
 * silêncio foi a escolha errada para um texto de emergência.
 */
const RAIZ = process.cwd();
const RUNNER = fs.readFileSync(
  path.join(RAIZ, 'src/container-runner.ts'),
  'utf-8',
);
const MODULOS = [
  'groups/whatsapp_atendimento-dra-marina/scripts/textos_pos_op.py',
  'groups/whatsapp_atendimento-dra-marina/scripts/textos_pre_op.py',
];

describe('o telefone da médica chega ao container', () => {
  it('TELEFONE_MEDICA está em FORWARDED_ENV_VARS', () => {
    const lista = RUNNER.slice(
      RUNNER.indexOf('const FORWARDED_ENV_VARS = ['),
      RUNNER.indexOf('];', RUNNER.indexOf('const FORWARDED_ENV_VARS = [')),
    );
    expect(lista).toContain("'TELEFONE_MEDICA'");
  });

  // ⛔ Toda env que um texto de paciente usa como slot PRECISA estar na lista.
  // Este teste varre os módulos de texto e cobra cada `os.environ.get` deles.
  it('toda env lida pelos módulos de texto é encaminhada', () => {
    const faltando: string[] = [];
    for (const m of MODULOS) {
      const src = fs.readFileSync(path.join(RAIZ, m), 'utf-8');
      for (const match of src.matchAll(/os\.environ\.get\(\s*"([A-Z_]+)"/g)) {
        if (!RUNNER.includes(`'${match[1]}'`))
          faltando.push(`${m}: ${match[1]}`);
      }
    }
    expect(faltando, faltando.join('\n')).toEqual([]);
  });
});

describe('ausência do telefone é erro, não buraco', () => {
  it.each(MODULOS)('%s levanta em vez de devolver vazio', (m) => {
    const src = fs.readFileSync(path.join(RAIZ, m), 'utf-8');
    expect(src).toContain('class TelefoneAusente');
    expect(src).toMatch(/if not t:\s*\n\s*raise TelefoneAusente/);
    // ⛔ O padrão que causou o incidente: devolver "" quando falta.
    //
    // ⚠️ Sem os comentários. A primeira versão varria o arquivo inteiro e caiu
    // no comentário que DESCREVE o padrão proibido — um teste que proíbe
    // explicar a regra obriga a apagar a explicação para ficar verde. Mesma
    // pegadinha do teste de "pagamento" no pré-operatório.
    const codigo = src
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(
      codigo,
      'voltou a engolir a ausência com uma string vazia',
    ).not.toMatch(/if t else ""/);
  });
});
