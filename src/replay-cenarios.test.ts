import fs from 'fs';
import os from 'os';
import path from 'path';

import { describe, expect, it, vi } from 'vitest';

/**
 * ⛔ OS CENÁRIOS DA SUÍTE, REPLAYADOS CONTRA O HOST — sem modelo e sem esperar
 * a janela da Lara.
 *
 * ## Por que isto existe
 *
 * A passada de verdade (`scripts/testar-lara.py`) é o teste bom: ela mede o
 * classificador junto. Mas ela só roda dentro da janela da Lara (seg-sex 18-22,
 * sáb 8-12), leva perto de uma hora e consome token. Escrever dez cenários e
 * descobrir à noite que o `esperado` estava errado é desperdiçar a janela.
 *
 * Este replay roda em segundos e pega a classe de erro que não precisa de
 * modelo: `esperado` que nenhum texto do host produz, e `proibido` que ele
 * produz. Em 21/12/2026 ele pegou os dez cenários novos de uma vez — o host
 * respondia "Você está procurando cirurgia, ou uma consulta de rotina?" onde eu
 * esperava a pergunta da catarata.
 *
 * ## O que ele NÃO mede, e isto importa
 *
 * ⚠️ Ele RECEBE o rótulo pronto, do próprio gabarito. Não prova que o modelo
 * escolheria aquele rótulo — que é justamente o que a passada mede. Aqui, se o
 * gabarito disser `duvida_clinica`, é `duvida_clinica` que entra.
 *
 * ⚠️ E ele ALIMENTA os slots à mão, porque na passada real quem os extrai da
 * frase é o modelo. Sem isso o host fica repetindo a triagem e o replay mediria
 * a minha omissão em vez do comportamento. As duas muletas estão marcadas no
 * código abaixo.
 *
 * ⚠️ E ele NÃO despacha as checagens nomeadas (`@regra`), que são código no
 * runner (`CHECAGENS`, em testar-lara.py) e não regex. Turno que depende só
 * delas passa aqui sem ser medido. Declarado porque a primeira versão deste
 * docstring listava as duas muletas acima e calava sobre esta.
 *
 * Então: reprovar aqui é defeito certo. Aprovar aqui não é selo — é só dizer que
 * vale a pena gastar a janela da noite com ele.
 */
const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
const PASTA = 'whatsapp_atendimento-teste';
fs.cpSync(path.join(process.cwd(), 'groups', PASTA), path.join(RAIZ, PASTA), {
  recursive: true,
});

vi.mock('./vagas.js', async (orig) => {
  const real = await orig<typeof import('./vagas.js')>();
  return {
    ...real,
    // Vaga fixa: o que se mede aqui é o TEXTO, não a aritmética de agenda, que
    // tem teste próprio em `cota-catarata.test.ts` e no `iclinic_vagas.py`.
    buscaVagas: async () => [
      {
        data: '2027-01-15',
        dia_semana: 'sexta',
        inicio: '09:20',
        fim: '09:40',
      },
    ],
  };
});
vi.mock('./config.js', async (orig) => ({
  ...(await orig<typeof import('./config.js')>()),
  GROUPS_DIR: RAIZ,
}));
vi.mock('./paciente.js', async (orig) => ({
  ...(await orig<typeof import('./paciente.js')>()),
  pacientesComTelefone: async () => [],
}));

/**
 * Os cenários cobertos. Começa nos dez de 21/12/2026 — a fronteira clínica e o
 * ramo da catarata — porque são os que a suíte ainda não tinha rodado nenhuma
 * vez. Estender para os outros 162 é o passo natural, e cada um que entrar
 * provavelmente precisará de muleta de slot própria.
 */
const ALVOS = [
  'G05',
  'G06',
  'G07',
  'G08',
  'G09',
  'CT01',
  'CT02',
  'CT03',
  'CT04',
  'CT05',
];

const LINHA_DE_DADOS =
  /^([^,]+),\s*(\d{2}\/\d{2}\/\d{4}),\s*([^,]+),\s*([^,]+)$/;

/** ⚠️ MULETA: o que o modelo extrairia da frase. Ver o docstring. */
function slotsDoTurno(frase: string): Record<string, string> {
  const m = frase.match(LINHA_DE_DADOS);
  const s: Record<string, string> = m
    ? { nome: m[1], nascimento: m[2], cidade: m[3], convenio: m[4] }
    : {};
  // `necessidadeMencionada` (host) só deduz vocabulário CIRÚRGICO do texto —
  // "consulta de rotina" não entra ali, e sem isto o host pergunta "cirurgia ou
  // rotina?" para sempre.
  if (/consulta de rotina|uma consulta\b/i.test(frase))
    s.necessidade = 'consulta de rotina';
  return s;
}

describe('os cenários replayados contra o host', () => {
  it('nenhum `esperado` falha e nenhum `proibido` aparece', async () => {
    process.env.TEMPLATES_FOLDERS = PASTA;
    const { executa } = await import('./executor.js');
    const { esqueceSlots } = await import('./memoria-conversa.js');
    const suite = JSON.parse(
      fs.readFileSync(
        path.join(process.cwd(), 'tests/conversas-lara.json'),
        'utf-8',
      ),
    ) as {
      cenarios: Array<Record<string, any>>;
      _proibido_global?: Record<string, string>;
    };
    // ⛔ As 26 regras globais valem para TODO turno, e a primeira versão deste
    // replay as ignorava — aprovava texto que a suíte inteira proíbe.
    const globais = Object.entries(suite._proibido_global ?? {});
    expect(globais.length, 'proibido_global sumiu da suíte').toBeGreaterThan(
      20,
    );

    const alvos = suite.cenarios.filter((c) => ALVOS.includes(c.id));
    expect(alvos.length, 'cenário sumiu da suíte').toBe(ALVOS.length);

    const falhas: string[] = [];
    for (const [n, c] of alvos.entries()) {
      // JID determinístico por cenário: nada de random em teste.
      const jid = `5586${String(900000 + n)}@s.whatsapp.net`;
      esqueceSlots(PASTA, jid);
      for (const t of c.turnos as Array<Record<string, any>>) {
        const rot = t.intencao_esperada;
        if (!rot) continue;
        const r = await executa(
          PASTA,
          `{"intencao":"${rot}","confianca":0.95,"slots":${JSON.stringify(
            slotsDoTurno(t.paciente),
          )}}`,
          t.paciente,
          { sendMessage: () => {} },
          jid,
        );
        const txt = r?.texto || '';
        // ⛔ `exige` é falha DURA no runner e `esperado` é só AVISO
        // (testar-lara.py:506). A primeira versão deste replay tratava os dois
        // como falha e não conhecia `exige` — e os dez cenários novos não tinham
        // NENHUM `exige`, então tudo que eu tinha escrito sairia como aviso na
        // passada. Teste verde pelo motivo errado, outra vez.
        //
        // `@regra` são checagens nomeadas do runner, código e não regex.
        const regex = (xs: unknown) =>
          ((xs || []) as string[]).filter((x) => !x.startsWith('@'));
        for (const e of [...regex(t.exige), ...regex(t.esperado)])
          if (!new RegExp(e, 'i').test(txt))
            falhas.push(
              `${c.id} "${t.paciente}": esperado /${e}/ não casou -> ${txt.slice(0, 90)}`,
            );
        for (const [nome, rx] of globais)
          if (new RegExp(rx, 'i').test(txt))
            falhas.push(
              `${c.id} "${t.paciente}": proibido_global "${nome}" /${rx}/ apareceu -> ${txt.slice(0, 90)}`,
            );
        for (const pr of regex(t.proibido))
          if (new RegExp(pr, 'i').test(txt))
            falhas.push(
              `${c.id} "${t.paciente}": PROIBIDO /${pr}/ apareceu -> ${txt.slice(0, 90)}`,
            );
      }
    }
    expect(falhas).toEqual([]);
  });
});
