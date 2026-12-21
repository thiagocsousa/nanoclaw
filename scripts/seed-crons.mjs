#!/usr/bin/env node
// Idempotent cron seeder — upserts scheduled_tasks rows into the local DB.
// Safe to run multiple times: existing rows are updated, new ones inserted.
// Called by deploy.sh after build.
//
// To add/change crons: edit the CRONS array below and redeploy.

import Database from 'better-sqlite3';
import { CronExpressionParser } from 'cron-parser';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, '..', 'store', 'messages.db');

const APPROVAL_JID = '558681512111@s.whatsapp.net';

// ── Prompt helpers ────────────────────────────────────────────────────────────

const midPrompt = (sessionLabel, session, adTargets) => `\
Mid-session run — ${sessionLabel} (UTC).

**Step 0 — Check rotation state**
Read /workspace/group/pipeline-state.json (if missing, treat all dates as epoch 0 and next_targets as "europe_mid").

Evaluate in order:
1. If days_since(promo_last_run) >= 7 AND promo_next_target == "${session}_mid" → run PROMO pipeline (see CLAUDE.md Rotation section). Update state: promo_last_run=now, flip promo_next_target to "${session === 'europe' ? 'americas' : 'europe'}_mid".
2. Elif days_since(news_last_run) >= 2 AND news_next_target == "${session}_mid" → run NEWS pipeline (see CLAUDE.md Rotation section). Update state: news_last_run=now, flip news_next_target to "${session === 'europe' ? 'americas' : 'europe'}_mid".
3. Else → run regular signals pipeline.

**Regular signals pipeline:**
/social-pipeline session=mid sessionLabel="${sessionLabel}" adTargets=${adTargets}`;

const SATURDAY_PROMPT = `\
Weekly recap — Saturday (10:00 UTC).

Fetch recent signals to build a data-driven week-in-review post:
\`\`\`
FLAGO_LIMIT=50 node scripts/flago.mjs
\`\`\`

Use the returned signals (real API data only — never invent) to create a "Week in Review" creative:
- sessionLabel: "Week in Review"
- Pick the 6 most notable signals from the response (mix bullish/bearish, spread across indices)
- Generate all 3 image formats + video:
  square: /workspace/group/tmp/images/creative-square-recap.png
  story:  /workspace/group/tmp/images/creative-story-recap.png
  landscape: /workspace/group/tmp/images/creative-landscape-recap.png
  video (Ken Burns from story): /workspace/group/tmp/images/creative-video-recap.mp4

Caption style: "This week's top signals across global markets."

Send square image to WhatsApp for approval. No ad campaigns for recap posts.`;

const SUNDAY_PROMPT = `\
Sunday post (14:00 UTC).

Read /workspace/group/pipeline-state.json (if missing, treat all dates as epoch 0).

Evaluate:
1. If days_since(promo_last_run) >= 7 → run PROMO pipeline (see CLAUDE.md Rotation section). Update state: promo_last_run=now.
2. Else → run NEWS pipeline (see CLAUDE.md Rotation section). Update state: news_last_run=now.

Sunday is not part of the mid-session alternating rotation — it picks whichever is due without flipping promo_next_target or news_next_target.`;

// ── Cron definitions ──────────────────────────────────────────────────────────

const CRONS = [
  {
    id: 'flago-cron-asia-early',
    schedule_value: '30 21 * * 0-4',  // 00:30 UTC Mon–Fri
    prompt: '/social-pipeline session=open sessionLabel="Asia Early Open" adTargets=JP,KR,AU',
  },
  {
    id: 'flago-cron-asia-late',
    schedule_value: '0 1 * * 1-5',    // 04:00 UTC Mon–Fri
    prompt: '/social-pipeline session=open sessionLabel="Asia Late Open" adTargets=HK,ID,MY,TH,IN',
  },
  {
    id: 'flago-cron-europe-open',
    schedule_value: '30 5 * * 1-5',   // 08:30 UTC Mon–Fri
    prompt: '/social-pipeline session=open sessionLabel="Europe Open" adTargets=GB,DE,FR,NL,CH,SE,ES,ZA',
  },
  {
    id: 'flago-cron-europe-mid',
    schedule_value: '30 8 * * 1-5',   // 11:30 UTC Mon–Fri
    prompt: midPrompt('Europe Mid', 'europe', 'GB,DE,FR,NL,CH,SE,ES,ZA'),
  },
  {
    id: 'flago-cron-americas-open',
    schedule_value: '0 11 * * 1-5',   // 14:00 UTC Mon–Fri
    prompt: '/social-pipeline session=open sessionLabel="Americas Open" adTargets=US,CA,MX,BR',
  },
  {
    id: 'flago-cron-americas-mid',
    schedule_value: '30 13 * * 1-5',  // 16:30 UTC Mon–Fri
    prompt: midPrompt('Americas Mid', 'americas', 'US,CA,MX,BR'),
  },
  {
    id: 'flago-cron-saturday',
    schedule_value: '0 7 * * 6',      // 10:00 UTC Sat
    prompt: SATURDAY_PROMPT,
  },
  {
    id: 'flago-cron-sunday',
    schedule_value: '0 11 * * 0',     // 14:00 UTC Sun
    prompt: SUNDAY_PROMPT,
  },
];

// ── Common fields ─────────────────────────────────────────────────────────────

const GROUP_FOLDER = 'whatsapp_alerta-invest';
const CHAT_JID     = 'alerta-invest@pipeline';
const NOW          = new Date().toISOString();

// ── Marina — avaliação pós-consulta ──────────────────────────────────────────

const MARINA_CRONS = [
  {
    id: 'marina-retorno-anual',
    group_folder: 'whatsapp_marina',
    chat_jid: '558699635479@s.whatsapp.net',
    schedule_value: '0 13 * * *',   // 13h local (America/Fortaleza)
    context_mode: 'group',
    // ⛔ ESTE ARQUIVO É A FONTE DA VERDADE DAS CRONS, não o banco. O
    // `deploy.sh` roda este seeder em TODO deploy e o upsert sobrescreve
    // `script`, `prompt`, `schedule_value` e `context_mode`.
    //
    // Em 04/12/2026 eu troquei o nome do script direto no `scheduled_tasks`,
    // conferi, e declarei feito. O deploy do dia seguinte reverteu — e o run
    // das 13h teria chamado um arquivo que não existe mais, sem avisar
    // ninguém: script inexistente é "script error", que o agent-runner trata
    // como "não acordar o agente". Falha silenciosa, igual à que o pipeline
    // acabou de sair.
    script: 'python3 /workspace/group/scripts/retorno_anual.py',
    prompt: `\
O retorno anual envia sozinho e NÃO te aciona (wakeAgent:false): o próprio script manda as mensagens e posta o resumo. Se este prompt chegar até você, algo saiu do script — apenas repasse o que vier no contexto, sem pedir seleção a ninguém.`,
  },
  {
    id: 'marina-avaliacao-diaria',
    group_folder: 'whatsapp_marina',
    chat_jid: '558699635479@s.whatsapp.net',
    // ⛔ UMA vez por dia, no fim do expediente. Eram SEIS (10,12,14,16,18,19h),
    // e isso era a doença: cada run sobrescrevia o pending do anterior, a
    // lista valia 2h e os pacientes apresentados ficavam marcados como vistos
    // — então quem saía numa lista não respondida não voltava na seguinte.
    // 44 envios entre maio e outubro/2026 e zero depois.
    //
    // 19h e não 18h: em 02/12/2026 ainda havia paciente sendo marcado como
    // atendido às 19h local; 18h perderia o último do dia.
    schedule_value: '0 19 * * 1-5', // 19h seg-sex, local (America/Fortaleza)
    context_mode: 'group',
    script: 'python3 /workspace/group/scripts/avaliacao_coletar.py',
    prompt: `\
A lista de avaliação é postada pelo PRÓPRIO script (wakeAgent:false) — você não monta a lista. Sua única função é: quando a Dra. Marina responder uma seleção, rodar \`send_avaliacoes_batch.py "SELEÇÃO"\` e encaminhar a saída exata dele. Nunca sugira enviar a todos: a escolha a dedo é dela.`,
  },
  {
    // ⛔ Estava SÓ no banco até 05/12/2026 — criado à mão no dia em que o
    // pipeline nasceu. O seeder não apaga linha `marina-%` que não conhece,
    // então ele sobrevivia aos deploys; o que não sobrevivia era a
    // reprodutibilidade: instalação nova não teria este cron, e nada no repo
    // dizia que ele existe. O irmão dele (retorno anual) ensinou a lição pelo
    // outro lado: eu editei o banco, o deploy reverteu, e quase deixei o run
    // das 13h chamando um arquivo apagado.
    id: 'marina-aniversario-diario',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '0 9 * * *',           // 9h todos os dias (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/aniversario_coletar.py',
    prompt: `<internal>Felicitacao de aniversario: o script seleciona quem recebe, agenda os envios escalonados e posta o resumo no grupo. wakeAgent:false, o agente nao participa.</internal>`,
  },
  {
    id: 'marina-nfse-diaria',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '30 18 * * 1-5',        // 18:30 seg-sex (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/nfse_coletar_pipeline.py',
    prompt: `\
O pipeline de NFS-e coletou os atendimentos particulares pendentes de emissão (dados no contexto como JSON: "pendentes", "sem_cpf", "janela").

Siga as instruções da seção "Pipeline de NFS-e (emissão de notas)" do seu CLAUDE.md: apresente a lista NUMERADA para aprovação e aguarde a seleção.

⚠️ Cada pendente traz \`pediu_nota\`. Quando for true, o PACIENTE pediu a nota em palavras no WhatsApp nos últimos 60 dias — marque essas linhas de forma visível (um 📄 antes do nome basta) e cite quantas são. É sinal de PRIORIDADE, não de autorização: quem escolhe o que emitir continua sendo quem responde. Quando nenhuma for true, não mencione o assunto.`,
  },
  {
    id: 'marina-agenda-amanha',
    group_folder: 'whatsapp_marina',
    chat_jid: '558699635479@s.whatsapp.net',   // Dra. Marina (mesmo chat da avaliação)
    schedule_value: '0 20 * * 0-4',             // 20h, domingo a quinta (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/iclinic_agenda_amanha.py',
    prompt: `\
Você recebeu a agenda do PRÓXIMO DIA da Dra. Marina (dados no contexto como JSON: "data", "dia_semana", "total", "agendamentos").

É apenas INFORMATIVO — siga a seção "Agenda do dia seguinte" do seu CLAUDE.md: monte o resumo e envie à Dra. Marina. NÃO peça nenhuma ação nem aprovação.`,
  },
  {
    id: 'marina-lembrete-coletar',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '0 15 * * 1-5',          // 15h seg-sex (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/lembrete_coletar.py',
    prompt: `\
<internal>Coleta de lembretes de consulta. O script busca a agenda da próxima véspera útil, agenda os envios escalonados e é silencioso (wakeAgent=false). Nenhuma ação sua é necessária.</internal>`,
  },
  {
    id: 'marina-lembrete-confirmacoes',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '0 17 * * 1-5',          // 17h seg-sex (America/Fortaleza)
    context_mode: 'group',
    script: 'python3 /workspace/group/scripts/lembrete_confirmacoes.py',
    prompt: `\
Você recebeu o resumo das confirmações de lembrete de consulta (dados no contexto: "confirmados", "recusados", "conferir", "sem_resposta", "alvo", "dia_semana", "total").

Siga a seção "Lembrete de consulta" do seu CLAUDE.md: poste o resumo NO GRUPO. NUNCA mande mensagem a paciente.`,
  },
  {
    id: 'marina-lembrete-autoreply',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '*/5 15-20 * * 1-5',     // a cada 5 min, 15h-20h seg-sex (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/lembrete_autoreply.py',
    prompt: `\
<internal>Auto-resposta fixa ao paciente que respondeu ao lembrete. O script envia uma mensagem padrão (confirmado / secretaria entra em contato) uma vez por paciente e é silencioso (wakeAgent=false). Nenhuma ação sua é necessária.</internal>`,
  },
  {
    // Retrato diário dos telefones que a clínica conhece.
    //
    // ⛔ É A FONTE DE "CONTATO NOVO" DA LARA (ver `src/contato-novo.ts`). Ela
    // só abre turno para quem nunca escreveu E não tem cadastro; o canal é
    // Node e não fala com a CNN, então lê este arquivo.
    //
    // ⚠️ SE ESTA CRON PARAR, a Lara CALA em vez de falar demais: sem retrato,
    // `avaliaContato` devolve `sem-retrato` e ninguém é novo. É o lado certo
    // de errar, mas é silencioso — some do relatório e ninguém nota. Vale
    // olhar no resumo semanal se o número de "não é novo" explodir.
    //
    // 5h: antes de qualquer expediente, e longe das outras tarefas.
    id: 'marina-pacientes-conhecidos',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',
    schedule_value: '0 5 * * *',
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/pacientes_conhecidos.py',
    prompt: `\
<internal>Retrato dos telefones conhecidos, usado para decidir se um contato é novo. Só leitura, nenhuma mensagem. Nenhuma ação sua é necessária.</internal>`,
  },
  {
    // Resumo SEMANAL para quem é dono da clínica. Só leitura, nada ao
    // paciente — fala com o grupo.
    //
    // ⛔ Segunda 8h05, DEPOIS do `marina-crm-fila-diaria` das 8h: ele
    // regenera o `crm_interesse.csv`, de onde sai a conversão. Rodar antes
    // leria o retrato da sexta. A idade do CSV sai no relatório de todo
    // jeito, mas depender disso seria aceitar o erro em vez de evitá-lo.
    //
    // ⚠️ O risco deste pipeline não é quebrar, é virar ruído: o
    // `sla_monitor.py` mandou 752 avisos em 70 dias e colheu 3 respostas. Por
    // isso o resumo fala de MUDANÇA e encolhe em semana parada.
    id: 'marina-resumo-semanal',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '5 8 * * 1',            // segunda, 8h05 (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/resumo_semanal.py',
    prompt: `\
<internal>Resumo semanal da clínica, postado no grupo. Só leitura, nenhuma mensagem a paciente. Nenhuma ação sua é necessária.</internal>`,
  },
  {
    // AVALIAÇÃO DA LARA, sábado à tarde (Thiago, 21/12/2026).
    //
    // Lê a fila de revisão da semana e lista o que ela NÃO soube classificar,
    // separado POR MOTIVO. O agente propõe melhoria só sobre o balde que o
    // script não decide.
    //
    // ⛔ SÁBADO À TARDE é fora da janela da Lara (sáb 8h-12h), e isso é
    // deliberado: a avaliação lê a semana fechada, e rodar dentro da janela
    // misturaria decisões que ainda vão acontecer.
    //
    // ⚠️ O QUE ELE NÃO MEDE: a Lara está em observação, então o material são
    // PROPOSTAS dela, não mensagens que chegaram a alguém. Dá para julgar "ela
    // soube o que era?"; não dá para julgar "a resposta resolveu?", porque não
    // existe reação de paciente para ler.
    //
    // ⚠️ VOLUME: ~21 decisões por semana, ~4 não classificadas. O script LISTA
    // em vez de calcular taxa, de propósito — percentual sobre 4 casos engana,
    // e este projeto já se enganou assim com "0% de conversão" em 8 pessoas.
    //
    // ⛔ O agente PROPÕE, não edita. `templates.json` tem texto aprovado pela
    // Marina. E antes de propor qualquer intenção nova, tem de ler a lista de
    // "quando usar DESCONHECIDO" no CLAUDE.md da pasta: metade do que parece
    // lacuna é escalada que a clínica decidiu — atestado, receita, laudo,
    // atendimento online, domiciliar, encaixe.
    id: 'lara-avaliacao-semanal',
    group_folder: 'whatsapp_atendimento-teste',
    chat_jid: '120363275085162068@g.us',   // grupo Assuntos Financeiros Dra Marina
    schedule_value: '0 14 * * 6',           // sábado, 14h (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/avaliar_lara.py',
    prompt: `\
<internal>Avaliação semanal da Lara. O script já postou o resumo no grupo e te passou, em \`data.a_triar\`, as mensagens que ELE não soube classificar — ele exclui com confiança spam, equipe, parceiro, cadastro e anexo, mas não distingue continuação de conversa de buraco de catálogo, porque isso exige ler o fio.

Sua tarefa: para cada uma, dizer se é (a) continuação de uma conversa que a recepção já atendia, (b) pergunta que JÁ tem intenção e o classificador errou — diga qual —, ou (c) pergunta sem intenção nenhuma.

Só o grupo (c) vira proposta. Antes de propor, leia a seção "Quando usar DESCONHECIDO" do CLAUDE.md desta pasta: atestado, receita, laudo, remarcação, atendimento online, domiciliar, encaixe e assunto alheio escalam DE PROPÓSITO, e propor intenção para eles desfaz decisão da clínica.

Poste no grupo apenas se houver (b) ou (c). Proponha o NOME e o critério (\`quando\`) da intenção; NUNCA escreva o texto que iria ao paciente — esse é da Dra. Marina. Nenhuma mensagem a paciente, em hipótese alguma.</internal>`,
  },
  {
    // Orientação PRÉ-operatória, na VÉSPERA às 19:30 (Thiago, 19/12/2026).
    //
    // ⛔ O horário não é estético: o texto da catarata abre com "Amanhã é o
    // dia da sua cirurgia". Disparar em outro dia faz o texto mentir na
    // primeira linha.
    //
    // ⛔ SÓ CATARATA E PRK. LASIK não tem pré-operatório escrito, e o script
    // recusa em vez de mandar o texto parecido.
    //
    // Não envia daqui: agenda uma task `once` por paciente com 60 a 180 s
    // entre elas, porque disparo no mesmo segundo é o que faz a Meta
    // bloquear o número.
    id: 'marina-pre-op-vespera',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',
    // ⛔ 19:15, QUINZE MINUTOS ANTES DO PÓS, e a defasagem é o ponto.
    //
    // Cada script escalona por dentro (60 a 180 s entre pacientes), mas eles
    // NÃO se conhecem: com os dois às 19:30, um dia que tivesse cirurgia
    // amanhã E cirurgia hoje produziria dois fluxos paralelos começando no
    // mesmo segundo — o escalonamento de cada um intacto, e ainda assim duas
    // mensagens quase juntas. É o padrão que o escalonamento existe para
    // evitar. Separar os horários resolve sem acrescentar aleatoriedade.
    schedule_value: '15 19 * * *',          // 19:15 (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/cirurgia_pre_op.py --enviar',
    prompt: `\
<internal>Orientação pré-operatória da véspera. Agenda o envio escalonado e some. Só acorda você quando alguém NÃO recebeu — cirurgia sem texto, não liberada, ou sem telefone.</internal>`,
  },
  {
    // Orientação PÓS-operatória, na noite da cirurgia.
    //
    // ⛔ 19:30, e UMA passada só. Começou em 18:45 (11/12/2026) e passou a
    // 19:30 em 19/12, para bater com o pré-operatório: "todas as mensagens
    // são às 19:30, seja do dia anterior, no dia da cirurgia ou D+3".
    // O custo é conhecido: `FINALIZADO` é marcado quando a secretária fecha o
    // prontuário, e cirurgia fechada depois das 19:30 não entra. O script NÃO
    // manda no dia seguinte — o texto fala em "esta primeira noite" e
    // chegaria errado — mas RELATA quem ficou de fora, para alguém decidir à
    // mão. Se o atraso virar rotina, a resposta é uma segunda passada mais
    // tarde, não alargar a janela.
    //
    // ⛔ SÓ LASIK por enquanto (mesma decisão). A catarata tem texto conferido
    // e está desligada em `CIRURGIAS_HABILITADAS`, não apagada: a liberação é
    // uma linha, não reescrever o texto.
    //
    // O script não envia: agenda uma task `once` por paciente, com 60 a 180 s
    // entre elas, porque disparo em massa no mesmo segundo é o que faz a Meta
    // bloquear o número.
    id: 'marina-pos-op-noite',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    // ⛔ 19:30, quinze minutos DEPOIS do pré-operatório. Os dois estavam no
    // mesmo minuto e colidiriam nos dias com cirurgia nas duas pontas — ver
    // o comentário do `marina-pre-op-vespera`.
    schedule_value: '30 19 * * *',          // 19:30 (America/Fortaleza)
    context_mode: 'isolated',
    script: 'python3 /workspace/group/scripts/cirurgia_pos_op.py --enviar',
    prompt: `\
<internal>Orientação pós-operatória da noite. Busca cirurgias FINALIZADAS hoje, agenda o envio escalonado e some. Só acorda você quando alguém NÃO recebeu — cirurgia sem texto, não liberada, ou sem telefone.</internal>`,
  },
  {
    // Resumo DIÁRIO da fila viva: quem escreveu nos últimos 7 dias e não
    // marcou. Pedido pelo Thiago em 09/12/2026, para acompanhar a fila alguns
    // dias antes de decidir se manda mensagem de retomada aos leads frios.
    //
    // ⛔ O resumo fala de MUDANÇA, não de estado — quem entrou, quem saiu, e
    // a oferta de horário que ficou sem resposta. Despejar as 41 linhas todo
    // dia seria repetir o `sla_monitor.py`, que mandou 752 avisos em 70 dias
    // e colheu 3 respostas. O CSV completo fica no disco para quem abrir.
    //
    // 8h: antes do expediente, para a fila do dia já estar na tela.
    // Roda a tabela primeiro (ela regenera o CSV que a fila lê).
    id: 'marina-crm-fila-diaria',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',
    schedule_value: '0 8 * * 1-5',
    context_mode: 'isolated',
    // ⚠️ UMA string só, sem concatenar. A guarda
    // `crons-apontam-para-arquivo.test.ts` lê este campo com regex de string
    // entre aspas simples: partida em duas, ela enxerga só a primeira metade e
    // o segundo script fica sem guarda nenhuma. Descoberto em 09/12/2026 ao
    // testar a própria guarda contra um arquivo inexistente — ela passou.
    script: 'python3 /workspace/group/scripts/crm_tabela.py >/dev/null && python3 /workspace/group/scripts/crm_fila.py --csv --diario',
    prompt: `<internal>Resumo diario da fila viva. wakeAgent:false, o agente \
nao participa.</internal>`,
  },
  {
    id: 'marina-sla-monitor',
    group_folder: 'whatsapp_atendimento-dra-marina',
    chat_jid: '120363287717747603@g.us',   // grupo Atendimento Dra Marina
    schedule_value: '*/5 8-18 * * 1-5',      // a cada 5 min, 8h-18h seg-sex (America/Fortaleza)
    context_mode: 'isolated',
    // ⛔ --minutos 10, não o default de 5. Medido em 09/12/2026: a mediana de
    // resposta da clínica é 3 min e 56% é respondido em até 5 — ou seja, o
    // limiar de 5 alertava sobre o tempo de operação NORMAL, 26,5 vezes por
    // dia, e 752 alertas em 70 dias produziram 3 respostas humanas.
    //
    // ⚠️ Subir mais NÃO resolve, e isso também foi medido: a 30 min ainda são
    // 13,7/dia e a 2h, 8,9/dia. A cauda é gorda — quando não é respondida nos
    // primeiros minutos, a mensagem costuma esperar horas. O volume é real.
    script: 'python3 /workspace/group/scripts/sla_monitor.py --minutos 10',
    prompt: `\
<internal>Monitor de tempo de resposta do atendimento. O script avisa o Thiago no privado (pelo número principal) quando um paciente passa de 5 min sem resposta humana, e é silencioso (wakeAgent=false). O horário comercial é definido por este cron — a VM roda em UTC, o script só faz aritmética de tempo. Nenhuma ação sua é necessária, e você NUNCA fala com o paciente que está esperando.</internal>`,
  },
];

// ── Upsert ────────────────────────────────────────────────────────────────────

const db = new Database(DB_PATH);

const upsert = db.prepare(`
  INSERT INTO scheduled_tasks
    (id, group_folder, chat_jid, prompt, schedule_type, schedule_value,
     status, context_mode, created_at)
  VALUES
    (@id, @group_folder, @chat_jid, @prompt, 'cron', @schedule_value,
     'active', 'isolated', @created_at)
  ON CONFLICT(id) DO UPDATE SET
    prompt         = excluded.prompt,
    schedule_value = excluded.schedule_value,
    status         = 'active'
`);

let inserted = 0, updated = 0;

const existing = new Set(
  db.prepare("SELECT id FROM scheduled_tasks WHERE id LIKE 'flago-%'")
    .all().map(r => r.id)
);

for (const cron of CRONS) {
  upsert.run({
    id:            cron.id,
    group_folder:  GROUP_FOLDER,
    chat_jid:      CHAT_JID,
    prompt:        cron.prompt,
    schedule_value: cron.schedule_value,
    created_at:    NOW,
  });
  if (existing.has(cron.id)) updated++; else inserted++;
}

// Remove stale flago-cron-* entries not in CRONS list
const validIds = new Set(CRONS.map(c => c.id));
const stale = [...existing].filter(id => !validIds.has(id));
if (stale.length) {
  // ⛔ OS LOGS PRIMEIRO. `task_run_logs.task_id` tem FOREIGN KEY para
  // `scheduled_tasks(id)`: apagar só a task dá SQLITE_CONSTRAINT_FOREIGNKEY e
  // DERRUBA O DEPLOY INTEIRO no passo de semeadura. É o que aconteceu em
  // 11/12/2026, na primeira vez que uma remoção encontrou uma cron que já
  // tinha rodado alguma vez. Este bloco carregava a mesma falha havia meses e
  // nunca disparou — só porque nenhuma `flago-*` removida tinha histórico.
  //
  // A forma certa já existia em `deleteTask` (`src/db.ts`), que apaga os logs
  // antes. Copiada para cá em vez de reinventada.
  const delLogs = db.prepare('DELETE FROM task_run_logs WHERE task_id = ?');
  const del = db.prepare('DELETE FROM scheduled_tasks WHERE id = ?');
  for (const id of stale) { delLogs.run(id); del.run(id); }
  console.log(`seed-crons: removed stale crons: ${stale.join(', ')}`);
}

// Fix stale next_run (null or in the past) so crons don't all fire at once on deploy
const TZ = process.env.TZ || 'America/Fortaleza';
const now = new Date().toISOString();
const fixNextRun = db.prepare(`
  UPDATE scheduled_tasks SET next_run = ?
  WHERE id = ? AND (next_run IS NULL OR next_run <= ?)
`);
let fixed = 0;
for (const cron of CRONS) {
  const next = CronExpressionParser.parse(cron.schedule_value, { tz: TZ }).next().toISOString();
  const result = fixNextRun.run(next, cron.id, now);
  if (result.changes) fixed++;
}
if (fixed) console.log(`seed-crons: fixed next_run for ${fixed} stale cron(s)`);

// ── Marina crons (with script support) ───────────────────────────────────────

const upsertMarina = db.prepare(`
  INSERT INTO scheduled_tasks
    (id, group_folder, chat_jid, prompt, script, schedule_type, schedule_value,
     status, context_mode, created_at)
  VALUES
    (@id, @group_folder, @chat_jid, @prompt, @script, 'cron', @schedule_value,
     'active', @context_mode, @created_at)
  ON CONFLICT(id) DO UPDATE SET
    prompt         = excluded.prompt,
    script         = excluded.script,
    schedule_value = excluded.schedule_value,
    context_mode   = excluded.context_mode,
    status         = 'active'
`);

let mi = 0, mu = 0;
const existingMarina = new Set(
  db.prepare("SELECT id FROM scheduled_tasks WHERE id LIKE 'marina-%'")
    .all().map(r => r.id)
);

for (const cron of MARINA_CRONS) {
  upsertMarina.run({ ...cron, created_at: NOW });
  if (existingMarina.has(cron.id)) mu++; else mi++;
  const next = CronExpressionParser.parse(cron.schedule_value, { tz: TZ }).next().toISOString();
  fixNextRun.run(next, cron.id, now);
}

// ⛔ REMOVE AS ÓRFÃS, como o bloco `flago-%` acima já fazia e este NÃO fazia.
//
// Descoberto em 11/12/2026 ao tirar `marina-danfse` da lista: sem isto, apagar
// uma cron daqui não apaga NADA — a linha continua no banco com
// `status='active'` e a tarefa segue disparando para sempre. Eu teria
// "removido" a cron e ela continuaria rodando, que é a forma de erro mais
// cara deste arquivo: o seeder é a fonte da verdade e passa a mentir.
//
// É a mesma lição do deploy que sobrescreve edição feita no banco, pelo
// avesso: lá o banco não manda, aqui o arquivo precisava mandar de verdade.
const validMarina = new Set(MARINA_CRONS.map(c => c.id));
const staleMarina = [...existingMarina].filter(id => !validMarina.has(id));
if (staleMarina.length) {
  // Os logs antes da task — ver o ⛔ no bloco `flago-%` acima.
  const delLogsMarina = db.prepare('DELETE FROM task_run_logs WHERE task_id = ?');
  const delMarina = db.prepare('DELETE FROM scheduled_tasks WHERE id = ?');
  for (const id of staleMarina) { delLogsMarina.run(id); delMarina.run(id); }
  console.log(`seed-marina: removed stale crons: ${staleMarina.join(', ')}`);
}

db.close();
console.log(`seed-crons: ${inserted} inserted, ${updated} updated, ${stale.length} removed`);
console.log(`seed-marina: ${mi} inserted, ${mu} updated, ${staleMarina.length} removed`);

// ── Seed registered groups ────────────────────────────────────────────────────

const db2 = new Database(DB_PATH);

const GROUPS = [
  {
    jid:              '558681512111@s.whatsapp.net',
    name:             'Thiago Carvalho',
    folder:           'whatsapp_main',
    trigger_pattern:  '@Andy',
    requires_trigger: 0,
    is_main:          1,
  },
  {
    jid:              '120363287717747603@g.us',
    name:             'Atendimento Dra Marina',
    folder:           'whatsapp_atendimento-dra-marina',
    trigger_pattern:  '@Andy',
    requires_trigger: 1,
    is_main:          0,
  },
  {
    jid:              '558699635479@s.whatsapp.net',
    name:             'Marina',
    folder:           'whatsapp_marina',
    trigger_pattern:  '@Andy',
    requires_trigger: 0,
    is_main:          0,
  },
];

const upsertGroup = db2.prepare(`
  INSERT OR REPLACE INTO registered_groups (jid, name, folder, trigger_pattern, added_at, container_config, requires_trigger, is_main)
  VALUES (@jid, @name, @folder, @trigger_pattern, @added_at, NULL, @requires_trigger, @is_main)
`);

// Remove stale/wrong JIDs not in the canonical GROUPS list
const STALE_JIDS = [
  '5586981142212@s.whatsapp.net', // typo: extra 9 in Marina's number
  '558681142212@s.whatsapp.net',  // old Marina number, replaced by 558699635479
];
const delGroup = db2.prepare('DELETE FROM registered_groups WHERE jid = ?');
for (const jid of STALE_JIDS) {
  const result = delGroup.run(jid);
  if (result.changes) console.log(`seed-groups: removed stale jid ${jid}`);
}

let gi = 0, gu = 0;
const existingGroups = new Set(
  db2.prepare('SELECT jid FROM registered_groups').all().map(r => r.jid)
);

for (const g of GROUPS) {
  upsertGroup.run({ ...g, added_at: NOW });
  if (existingGroups.has(g.jid)) gu++; else gi++;
}

db2.close();
console.log(`seed-groups: ${gi} inserted, ${gu} updated`);
