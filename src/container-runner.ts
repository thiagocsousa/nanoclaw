/**
 * Container Runner for NanoClaw
 * Spawns agent execution in containers and handles IPC
 */
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  CONTAINER_IMAGE,
  CONTAINER_MAX_OUTPUT_SIZE,
  CONTAINER_TIMEOUT,
  CREDENTIAL_PROXY_PORT,
  DATA_DIR,
  GROUPS_DIR,
  IDLE_TIMEOUT,
  TIMEZONE,
  wantsTemplates,
} from './config.js';
import { resolveGroupFolderPath, resolveGroupIpcPath } from './group-folder.js';
import { logger } from './logger.js';
import {
  CONTAINER_HOST_GATEWAY,
  CONTAINER_RUNTIME_BIN,
  hostGatewayArgs,
  readonlyMountArgs,
  stopContainer,
} from './container-runtime.js';
import { detectAuthMode } from './credential-proxy.js';
import { readEnvFile } from './env.js';
import { validateAdditionalMounts } from './mount-security.js';
import { RegisteredGroup } from './types.js';

// Integration env vars forwarded from .env into every container.
// These are service credentials (Meta, Google Ads, etc.) — not Anthropic secrets.
// Anthropic credentials are handled separately by the credential proxy.
const FORWARDED_ENV_VARS = [
  // ⛔ O TELEFONE DA MÉDICA. Faltava aqui, e em 11/12/2026 isso chegou a duas
  // pacientes recém-operadas: a orientação pós-LASIK diz "se sentir dor forte
  // ou a visão piorar, mande uma mensagem direto para ela: {telefone}", e o
  // slot renderizou VAZIO — saiu "para ela: **." O host tinha a variável; o
  // container, não, porque a lista é esta e ela não estava nela.
  //
  // ⚠️ A ausência agora é ERRO, não buraco: `textos_pos_op.py` e
  // `textos_pre_op.py` recusam renderizar sem o telefone. Mas a correção de
  // verdade é a variável chegar, e é esta linha.
  'TELEFONE_MEDICA',
  // Meta
  'META_ACCESS_TOKEN',
  'META_AD_ACCOUNT_ID',
  'META_PAGE_ID',
  'META_INSTAGRAM_ID',
  'INSTAGRAM_BUSINESS_ACCOUNT_ID',
  'FACEBOOK_PAGE_ID',
  // Google Ads
  'GOOGLE_ADS_DEVELOPER_TOKEN',
  'GOOGLE_ADS_CUSTOMER_ID',
  'GOOGLE_ADS_CLIENT_ID',
  'GOOGLE_ADS_CLIENT_SECRET',
  'GOOGLE_ADS_REFRESH_TOKEN',
  // Flago
  'FLAGO_API_KEY',
  'FLAGO_AGENT_API_KEY',
  'FLAGO_CF_BASE_URL',
  // X / Twitter
  'X_API_KEY',
  'X_API_SECRET',
  'X_ACCESS_TOKEN',
  'X_ACCESS_SECRET',
  'X_BEARER_TOKEN',
  // TikTok
  'TIKTOK_ACCESS_TOKEN',
  'TIKTOK_CLIENT_KEY',
  'TIKTOK_CLIENT_SECRET',
  'TIKTOK_REFRESH_TOKEN',
  'TIKTOK_ADVERTISER_ID',
  // YouTube
  'YOUTUBE_API_KEY',
  'YOUTUBE_OAUTH_TOKEN',
  'YOUTUBE_CLIENT_ID',
  'YOUTUBE_CLIENT_SECRET',
  'YOUTUBE_REFRESH_TOKEN',
  'YOUTUBE_CHANNEL_ID',
  // LinkedIn
  'LINKEDIN_CLIENT_ID',
  'LINKEDIN_CLIENT_SECRET',
  'LINKEDIN_REFRESH_TOKEN',
  'LINKEDIN_ACCESS_TOKEN',
  'LINKEDIN_ORGANIZATION_ID',
  'LINKEDIN_PERSON_ID',
  // Reddit
  'REDDIT_CLIENT_ID',
  'REDDIT_CLIENT_SECRET',
  'REDDIT_USERNAME',
  'REDDIT_PASSWORD',
  // Reddit Ads (separate app credentials)
  'REDDIT_ADS_CLIENT_ID',
  'REDDIT_ADS_CLIENT_SECRET',
  'REDDIT_ADS_ACCOUNT_ID',
  // X Ads (separate from organic credentials)
  'X_AD_ACCOUNT_ID',
  'X_FUNDING_INSTRUMENT_ID',
  // Cloudinary
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
  // NFS-e Teresina (Dra. Marina) — certificado A1 (base64) + senha + iClinic
  'NFSE_CERT_B64',
  'NFSE_CERT_PASSWORD',
  'NFSE_RPS_INICIAL',
  'NFSE_INICIO',
  // ⚠️ O piso da fonte AGENDA. O `nfse_coletar.py` LÊ esta env desde
  // 11/11/2026 (`AGENDA_DESDE = os.environ.get('NFSE_AGENDA_DESDE', ...)`),
  // mas ela não estava aqui — então mexer nela no `.env` não fazia nada e o
  // piso ficava preso no padrão. Botão documentado que não liga em nada é
  // pior que botão inexistente: eu ia baixar o piso para alcançar um
  // atendimento de 21/10 e concluir que o coletor estava errado.
  'NFSE_AGENDA_DESDE',
  'NFSE_PROXY',
  'NFSE_AMBIENTE',
  // Padrão Nacional (DPS). A emissão roda DENTRO do container, então o modo
  // precisa chegar aqui: sem isto o pipeline lê o default 'abrasf' e falha com
  // L999 ("utilize o Novo emissor ajustado ao padrão nacional"), que é
  // exatamente o que a prefeitura passou a responder em 05/10/2026 para quem
  // não é do Simples. As outras vars do DPS têm default seguro em código
  // (NFSE_DPS_SERIE já é 10001, a faixa do L0022) — ver
  // docs/NFSE-DPS-MIGRACAO.md. A INICIAL fica aqui só para dar como mudar o
  // começo da sequência de nDPS sem precisar de outro deploy.
  'NFSE_MODO',
  'NFSE_DPS_INICIAL',
  // Senha do portal DSF. A DPS não devolve código de verificação, então o PDF
  // (DANFSE) é obtido pelo `nfse_danfse_portal.py`, que entra no portal com
  // Playwright e intercepta o código. Sem esta var o coletor morre com
  // "defina NFSE_PORTAL_SENHA no .env" e a fila de PDFs nunca anda — foi o que
  // deixou a nota 3460 sem PDF em 05/10/2026. O USUÁRIO não precisa vir: é o
  // CNPJ da clínica e já tem padrão em código (`_usuario_padrao`).
  'NFSE_PORTAL_SENHA',
  // Atendimento ao paciente: alarme sonoro (ntfy) e rota do escalonamento.
  // Sem isto o escalar.py roda sem alarme e NINGUÉM é acordado — o tipo de
  // falha silenciosa que só aparece na emergência de verdade.
  'NTFY_TOPIC',
  'NTFY_SERVIDOR',
  'ESCALONAMENTO_JID',
  'ESCALONAMENTO_FOLDER',

  // Clínica nas Nuvens — substitui o iClinic a partir de 26/10/2026. Ver
  // `docs/CNN-MAPEAMENTO.md` e `groups/*/scripts/cnn.py`.
  'CNN_CLIENT_ID',
  'CNN_CLIENT_SECRET',
  'CNN_CID',
  // iClinic consultório Dra. Marina (laudo de topografia)
  // ⛔ As quatro `ICLINIC_*` saíram em 25/10/2026, quando o laudo de
  // topografia — o último leitor — deixou de falar com o iClinic. Verificado,
  // não deduzido: `grep -rn 'ICLINIC_' groups/ scripts/ container/ src/` não
  // devolve UM leitor fora de comentário.
  //
  // ⚠️ A senha do consultório está no histórico do git e **tem de ser
  // rotacionada**. Tirá-la daqui para de entregá-la a todo container de agente
  // que sobe, o que reduz a exposição; não anula a que já vazou.
  //
  // O iClinic fica de pé até 20/11, mas só para alguém abrir no navegador. Se
  // um script voltar a precisar dele, as chaves voltam junto com o script —
  // e aí este comentário é o lugar de dizer por quê.
  // Cálculo de LIO (Dra. Marina) — 2captcha p/ o reCAPTCHA do ESCRS/Kane
  'ESCRS_2CAPTCHA_KEY',
  // Proxy residencial (2captcha) só p/ o ESCRS — evita rate-limit por IP
  'ESCRS_PROXY',
];

// Sentinel markers for robust output parsing (must match agent-runner)
const OUTPUT_START_MARKER = '---NANOCLAW_OUTPUT_START---';
const OUTPUT_END_MARKER = '---NANOCLAW_OUTPUT_END---';

export interface ContainerInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  approvalJid?: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  script?: string;
}

export interface ContainerOutput {
  status: 'success' | 'error';
  result: string | null;
  newSessionId?: string;
  error?: string;
}

interface VolumeMount {
  hostPath: string;
  containerPath: string;
  readonly: boolean;
}

function buildVolumeMounts(
  group: RegisteredGroup,
  isMain: boolean,
): VolumeMount[] {
  const mounts: VolumeMount[] = [];
  const projectRoot = process.cwd();
  const groupDir = resolveGroupFolderPath(group.folder);

  if (isMain) {
    // Main gets the project root read-only. Writable paths the agent needs
    // (store, group folder, IPC, .claude/) are mounted separately below.
    // Read-only prevents the agent from modifying host application code
    // (src/, dist/, package.json, etc.) which would bypass the sandbox
    // entirely on next restart.
    mounts.push({
      hostPath: projectRoot,
      containerPath: '/workspace/project',
      readonly: true,
    });

    // Shadow .env so the agent cannot read secrets from the mounted project root.
    // Credentials are injected by the credential proxy, never exposed to containers.
    const envFile = path.join(projectRoot, '.env');
    if (fs.existsSync(envFile)) {
      mounts.push({
        hostPath: '/dev/null',
        containerPath: '/workspace/project/.env',
        readonly: true,
      });
    }

    // Main gets writable access to the store (SQLite DB) so it can
    // query and write to the database directly.
    const storeDir = path.join(projectRoot, 'store');
    mounts.push({
      hostPath: storeDir,
      containerPath: '/workspace/project/store',
      readonly: false,
    });

    // Main also gets its group folder as the working directory
    mounts.push({
      hostPath: groupDir,
      containerPath: '/workspace/group',
      readonly: false,
    });

    // Global memory directory — writable for main so it can update shared context
    const globalDir = path.join(GROUPS_DIR, 'global');
    if (fs.existsSync(globalDir)) {
      mounts.push({
        hostPath: globalDir,
        containerPath: '/workspace/global',
        readonly: false,
      });
    }
  } else {
    // Other groups only get their own folder
    mounts.push({
      hostPath: groupDir,
      containerPath: '/workspace/group',
      readonly: false,
    });

    // Global memory directory (read-only for non-main)
    // Only directory mounts are supported, not file mounts
    const globalDir = path.join(GROUPS_DIR, 'global');
    if (fs.existsSync(globalDir)) {
      mounts.push({
        hostPath: globalDir,
        containerPath: '/workspace/global',
        readonly: true,
      });
    }
  }

  // Per-group Claude sessions directory (isolated from other groups)
  // Each group gets their own .claude/ to prevent cross-group session access
  const groupSessionsDir = path.join(
    DATA_DIR,
    'sessions',
    group.folder,
    '.claude',
  );
  fs.mkdirSync(groupSessionsDir, { recursive: true });
  const settingsFile = path.join(groupSessionsDir, 'settings.json');
  if (!fs.existsSync(settingsFile)) {
    fs.writeFileSync(
      settingsFile,
      JSON.stringify(
        {
          env: {
            // Enable agent swarms (subagent orchestration)
            // https://code.claude.com/docs/en/agent-teams#orchestrate-teams-of-claude-code-sessions
            CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
            // Load CLAUDE.md from additional mounted directories
            // https://code.claude.com/docs/en/memory#load-memory-from-additional-directories
            CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
            // Enable Claude's memory feature (persists user preferences between sessions)
            // https://code.claude.com/docs/en/memory#manage-auto-memory
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
          },
        },
        null,
        2,
      ) + '\n',
    );
  }

  // Sync skills from container/skills/ into each group's .claude/skills/
  const skillsSrc = path.join(process.cwd(), 'container', 'skills');
  const skillsDst = path.join(groupSessionsDir, 'skills');
  if (fs.existsSync(skillsSrc)) {
    for (const skillDir of fs.readdirSync(skillsSrc)) {
      const srcDir = path.join(skillsSrc, skillDir);
      if (!fs.statSync(srcDir).isDirectory()) continue;
      const dstDir = path.join(skillsDst, skillDir);
      fs.cpSync(srcDir, dstDir, { recursive: true });
    }
  }
  mounts.push({
    hostPath: groupSessionsDir,
    containerPath: '/home/node/.claude',
    readonly: false,
  });

  // Per-group IPC namespace: each group gets its own IPC directory
  // This prevents cross-group privilege escalation via IPC
  const groupIpcDir = resolveGroupIpcPath(group.folder);
  fs.mkdirSync(path.join(groupIpcDir, 'messages'), { recursive: true });
  fs.mkdirSync(path.join(groupIpcDir, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(groupIpcDir, 'input'), { recursive: true });
  mounts.push({
    hostPath: groupIpcDir,
    containerPath: '/workspace/ipc',
    readonly: false,
  });

  // Copy agent-runner source into a per-group writable location so agents
  // can customize it (add tools, change behavior) without affecting other
  // groups. Recompiled on container startup via entrypoint.sh.
  const agentRunnerSrc = path.join(
    projectRoot,
    'container',
    'agent-runner',
    'src',
  );
  const groupAgentRunnerDir = path.join(
    DATA_DIR,
    'sessions',
    group.folder,
    'agent-runner-src',
  );
  if (fs.existsSync(agentRunnerSrc)) {
    const srcIndex = path.join(agentRunnerSrc, 'index.ts');
    const cachedIndex = path.join(groupAgentRunnerDir, 'index.ts');
    const needsCopy =
      !fs.existsSync(groupAgentRunnerDir) ||
      !fs.existsSync(cachedIndex) ||
      (fs.existsSync(srcIndex) &&
        fs.statSync(srcIndex).mtimeMs > fs.statSync(cachedIndex).mtimeMs);
    if (needsCopy) {
      fs.cpSync(agentRunnerSrc, groupAgentRunnerDir, { recursive: true });
    }
  }
  mounts.push({
    hostPath: groupAgentRunnerDir,
    containerPath: '/app/src',
    readonly: false,
  });

  // Additional mounts validated against external allowlist (tamper-proof from containers)
  if (group.containerConfig?.additionalMounts) {
    const validatedMounts = validateAdditionalMounts(
      group.containerConfig.additionalMounts,
      group.name,
      isMain,
    );
    mounts.push(...validatedMounts);
  }

  return mounts;
}

/**
 * As credenciais de integração presentes no `.env`, já filtradas.
 *
 * ⛔ Fonte ÚNICA para as duas pontas: quais chaves entram como `-e CHAVE` no
 * `docker run`, e quais valores entram no ambiente do processo docker. Se as
 * duas pontas filtrassem por conta própria, uma chave presente numa e ausente
 * na outra subiria o container com a variável declarada e vazia — que é pior
 * que ausente, porque `os.environ.get` devolve string vazia em vez de falhar.
 */
export function segredosDeIntegracao(): Record<string, string> {
  const doArquivo = readEnvFile(FORWARDED_ENV_VARS);
  const out: Record<string, string> = {};
  for (const key of FORWARDED_ENV_VARS) {
    if (doArquivo[key]) out[key] = doArquivo[key];
  }
  return out;
}

function buildContainerArgs(
  mounts: VolumeMount[],
  containerName: string,
  input?: { chatJid?: string; groupFolder?: string; approvalJid?: string },
): string[] {
  const args: string[] = ['run', '-i', '--rm', '--name', containerName];

  // Pass host timezone so container's local time matches the user's
  args.push('-e', `TZ=${TIMEZONE}`);

  // Route API traffic through the credential proxy (containers never see real secrets)
  args.push(
    '-e',
    `ANTHROPIC_BASE_URL=http://${CONTAINER_HOST_GATEWAY}:${CREDENTIAL_PROXY_PORT}`,
  );

  // Mirror the host's auth method with a placeholder value.
  // API key mode: SDK sends x-api-key, proxy replaces with real key.
  // OAuth mode:   SDK exchanges placeholder token for temp API key,
  //               proxy injects real OAuth token on that exchange request.
  const authMode = detectAuthMode();
  if (authMode === 'api-key') {
    args.push('-e', 'ANTHROPIC_API_KEY=placeholder');
  } else {
    args.push('-e', 'CLAUDE_CODE_OAUTH_TOKEN=placeholder');
  }

  // ⛔ `-e CHAVE`, SEM valor. O valor viaja pelo ambiente do processo docker,
  // que `spawnDoContainer` injeta — ver `segredosDeIntegracao`.
  //
  // Até 30/10/2026 era `-e CHAVE=valor`, e isso punha TODO segredo de
  // integração na linha de comando. Linha de comando não é privada: medido na
  // VM no mesmo dia,
  //
  //     /proc/<pid>/cmdline   -r--r--r--   qualquer usuário lê
  //     /proc/<pid>/environ   -r--------   só o dono
  //
  // e a máquina tem três usuários. Logado como um deles, sem sudo, um `ps`
  // mostrava o token do Meta, as chaves do X, TikTok, YouTube, LinkedIn,
  // Cloudinary, FLAGO, 2captcha, o `CNN_CLIENT_SECRET`, a senha do portal da
  // NFS-e — e o `NFSE_CERT_B64` com o `NFSE_CERT_PASSWORD` ao lado, que é o
  // certificado A1 da clínica e a senha dele na mesma linha.
  //
  // Isso contrariava o desenho declarado no CLAUDE.md ("nenhuma chave ou token
  // é passado aos containers diretamente"), e o jeito de descobrir foi um
  // `ps -eo args` que eu rodei para outra coisa.
  //
  // ⚠️ A forma sem valor exige que o valor esteja no ambiente de QUEM CHAMA o
  // docker. O processo do app NÃO recebe o `.env` pelo ambiente — o
  // `ecosystem.config.cjs` só define `NODE_ENV` —, então herdar `process.env`
  // não basta e `spawn` leva um `env` explícito. É a mesma pegadinha que criou
  // o `garanteCredenciais` em `vagas.ts`, e é por isso que as duas pontas leem
  // da MESMA função: duas listas divergem, e divergir aqui sobe container sem
  // credencial.
  for (const key of Object.keys(segredosDeIntegracao())) {
    args.push('-e', key);
  }

  // Runtime-specific args for host gateway resolution
  args.push(...hostGatewayArgs());

  // Run as host user so bind-mounted files are accessible.
  // Skip when running as root (uid 0), as the container's node user (uid 1000),
  // or when getuid is unavailable (native Windows without WSL).
  const hostUid = process.getuid?.();
  const hostGid = process.getgid?.();
  if (hostUid != null && hostUid !== 0 && hostUid !== 1000) {
    args.push('--user', `${hostUid}:${hostGid}`);
    args.push('-e', 'HOME=/home/node');
  }

  // Inject routing context so scripts (e.g. generate-image.mjs) can write
  // IPC files directly without requiring the agent to call a tool.
  // approvalJid overrides chatJid — used for pipeline groups with virtual JIDs
  // that should deliver notifications to a real WhatsApp chat.
  const effectiveChatJid = input?.approvalJid || input?.chatJid;
  if (effectiveChatJid)
    args.push('-e', `NANOCLAW_CHAT_JID=${effectiveChatJid}`);

  // ⛔ MODO CLASSIFICADOR. Pasta que responde por tabela não redige: o agente
  // devolve `{intencao, confianca, slots, id_mensagem}` e o HOST escolhe todo
  // o texto. Então ele não precisa de ferramenta, nem do system prompt de
  // agente de código — e pagava pelos dois a cada mensagem de paciente.
  //
  // Medido em 04/11/2026, o primeiro dia útil da Lara no ar: 669 DMs num dia,
  // contra 6–29 na semana anterior, e a cota de 5 horas estourou duas vezes.
  // Cada um desses turnos levava o preset do Claude Code mais DEZENOVE
  // definições de ferramenta (Bash, Read, Write, Edit, Glob, Grep, WebSearch,
  // WebFetch, Task, TeamCreate, SendMessage, Skill…) para devolver uma linha
  // de JSON.
  //
  // A ironia é que o `CLAUDE.md` da pasta abre com "⛔ Não leia arquivo
  // nenhum, não rode script" — a instrução já proibia o que as ferramentas
  // existiam para permitir. Aqui isso deixa de ser pedido e passa a ser
  // impossível, que é o que o Thiago chamou de "mais determinístico".
  if (wantsTemplates(input?.groupFolder)) {
    args.push('-e', 'NANOCLAW_MODO_CLASSIFICADOR=1');
    // ⚠️ E o MODELO, que mora no `.env` e não no ambiente do processo: o
    // `ecosystem.config.cjs` só define `NODE_ENV`, então `process.env` não o
    // tem e `-e NOME` sem valor não passaria nada.
    //
    // Sem esta linha a env ficaria no `.env` sem efeito nenhum — eu teria
    // anunciado a troca de modelo e nada teria mudado. Achado em 04/11/2026,
    // conferindo se o host repassava antes de declarar feito.
    const modelo = readEnvFile([
      'NANOCLAW_MODELO_CLASSIFICADOR',
    ]).NANOCLAW_MODELO_CLASSIFICADOR;
    if (modelo) args.push('-e', `NANOCLAW_MODELO_CLASSIFICADOR=${modelo}`);
  }
  if (input?.groupFolder)
    args.push('-e', `NANOCLAW_GROUP_FOLDER=${input.groupFolder}`);

  for (const mount of mounts) {
    if (mount.readonly) {
      args.push(...readonlyMountArgs(mount.hostPath, mount.containerPath));
    } else {
      args.push('-v', `${mount.hostPath}:${mount.containerPath}`);
    }
  }

  args.push(CONTAINER_IMAGE);

  return args;
}

export async function runContainerAgent(
  group: RegisteredGroup,
  input: ContainerInput,
  onProcess: (proc: ChildProcess, containerName: string) => void,
  onOutput?: (output: ContainerOutput) => Promise<void>,
): Promise<ContainerOutput> {
  const startTime = Date.now();

  const groupDir = resolveGroupFolderPath(group.folder);
  fs.mkdirSync(groupDir, { recursive: true });

  const mounts = buildVolumeMounts(group, input.isMain);
  const safeName = group.folder.replace(/[^a-zA-Z0-9-]/g, '-');
  // ⚠️ `nanoclaw-agent-`, não `nanoclaw-${pasta}-`. O prefixo precisa ser
  // DISJUNTO do `nanoclaw-script-` de `script-container.ts`, porque a varredura
  // periódica colhe à força tudo que casa o dele com mais de alguns minutos de
  // vida. Com o nome antigo, um grupo chamado `script` produzia
  // `nanoclaw-script-<ts>` e o container de AGENTE era morto no meio da
  // conversa do paciente — justamente o desastre que a varredura diz evitar. A
  // segurança estava apoiada em nenhum grupo se chamar `script`.
  // `cleanupOrphans()` continua achando os dois: ela filtra por `nanoclaw-`.
  const containerName = `nanoclaw-agent-${safeName}-${Date.now()}`;
  const containerArgs = buildContainerArgs(mounts, containerName, {
    ...input,
    approvalJid: group.containerConfig?.approvalJid,
  });

  logger.debug(
    {
      group: group.name,
      containerName,
      mounts: mounts.map(
        (m) =>
          `${m.hostPath} -> ${m.containerPath}${m.readonly ? ' (ro)' : ''}`,
      ),
      containerArgs: containerArgs.join(' '),
    },
    'Container mount configuration',
  );

  logger.info(
    {
      group: group.name,
      containerName,
      mountCount: mounts.length,
      isMain: input.isMain,
    },
    'Spawning container agent',
  );

  const logsDir = path.join(groupDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  return new Promise((resolve) => {
    const container = spawn(CONTAINER_RUNTIME_BIN, containerArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // Os valores que o `-e CHAVE` (sem valor) vai buscar. Ficam no `environ`
      // deste processo, que só o dono lê — não no `cmdline`, que é público.
      env: { ...process.env, ...segredosDeIntegracao() },
    });

    onProcess(container, containerName);

    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;

    container.stdin.write(JSON.stringify(input));
    container.stdin.end();

    // Streaming output: parse OUTPUT_START/END marker pairs as they arrive
    let parseBuffer = '';
    let newSessionId: string | undefined;
    let outputChain = Promise.resolve();

    container.stdout.on('data', (data) => {
      const chunk = data.toString();

      // Always accumulate for logging
      if (!stdoutTruncated) {
        const remaining = CONTAINER_MAX_OUTPUT_SIZE - stdout.length;
        if (chunk.length > remaining) {
          stdout += chunk.slice(0, remaining);
          stdoutTruncated = true;
          logger.warn(
            { group: group.name, size: stdout.length },
            'Container stdout truncated due to size limit',
          );
        } else {
          stdout += chunk;
        }
      }

      // Stream-parse for output markers
      if (onOutput) {
        parseBuffer += chunk;
        let startIdx: number;
        while ((startIdx = parseBuffer.indexOf(OUTPUT_START_MARKER)) !== -1) {
          const endIdx = parseBuffer.indexOf(OUTPUT_END_MARKER, startIdx);
          if (endIdx === -1) break; // Incomplete pair, wait for more data

          const jsonStr = parseBuffer
            .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
            .trim();
          parseBuffer = parseBuffer.slice(endIdx + OUTPUT_END_MARKER.length);

          try {
            const parsed: ContainerOutput = JSON.parse(jsonStr);
            if (parsed.newSessionId) {
              newSessionId = parsed.newSessionId;
            }
            hadStreamingOutput = true;
            // Activity detected — reset the hard timeout
            resetTimeout();
            // Call onOutput for all markers (including null results)
            // so idle timers start even for "silent" query completions.
            outputChain = outputChain.then(() => onOutput(parsed));
          } catch (err) {
            logger.warn(
              { group: group.name, error: err },
              'Failed to parse streamed output chunk',
            );
          }
        }
      }
    });

    container.stderr.on('data', (data) => {
      const chunk = data.toString();
      const lines = chunk.trim().split('\n');
      for (const line of lines) {
        if (line) logger.debug({ container: group.folder }, line);
      }
      // Don't reset timeout on stderr — SDK writes debug logs continuously.
      // Timeout only resets on actual output (OUTPUT_MARKER in stdout).
      if (stderrTruncated) return;
      const remaining = CONTAINER_MAX_OUTPUT_SIZE - stderr.length;
      if (chunk.length > remaining) {
        stderr += chunk.slice(0, remaining);
        stderrTruncated = true;
        logger.warn(
          { group: group.name, size: stderr.length },
          'Container stderr truncated due to size limit',
        );
      } else {
        stderr += chunk;
      }
    });

    let timedOut = false;
    let hadStreamingOutput = false;
    const configTimeout = group.containerConfig?.timeout || CONTAINER_TIMEOUT;
    // Grace period: hard timeout must be at least IDLE_TIMEOUT + 30s so the
    // graceful _close sentinel has time to trigger before the hard kill fires.
    const timeoutMs = Math.max(configTimeout, IDLE_TIMEOUT + 30_000);

    const killOnTimeout = () => {
      timedOut = true;
      /**
       * ⚠️ O NÍVEL depende de já ter havido saída, e aqui isso já se sabe.
       *
       * Até 23/10/2026 esta linha era sempre ERROR, e o desfecho verdadeiro saía
       * depois em INFO (`timed out after output`) ou ERROR (`with no output`).
       * Medido no log da VM, por PID: dos 41 timeouts, 41 tinham saída e ZERO
       * ficaram sem — ou seja, eram todos recolhimento por ociosidade, o
       * desenho do `IDLE_TIMEOUT` funcionando. Eu tinha lido esses 41 como
       * "turnos sem resposta" e relatado isso ao Thiago; estava errado.
       *
       * Rotular limpeza de rotina como ERROR enche o log de erro e esconde o
       * que é erro de verdade — o mesmo custo do ruído do preview de link.
       */
      const soOcioso = hadStreamingOutput;
      logger[soOcioso ? 'info' : 'error'](
        { group: group.name, containerName, tevesSaida: hadStreamingOutput },
        soOcioso
          ? 'Container ocioso recolhido (já havia respondido)'
          : 'Container timeout sem saída, stopping gracefully',
      );
      try {
        stopContainer(containerName);
      } catch (err) {
        logger.warn(
          { group: group.name, containerName, err },
          'Graceful stop failed, force killing',
        );
        container.kill('SIGKILL');
      }
    };

    let timeout = setTimeout(killOnTimeout, timeoutMs);

    // Reset the timeout whenever there's activity (streaming output)
    const resetTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(killOnTimeout, timeoutMs);
    };

    container.on('close', (code) => {
      clearTimeout(timeout);
      const duration = Date.now() - startTime;

      if (timedOut) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const timeoutLog = path.join(logsDir, `container-${ts}.log`);
        fs.writeFileSync(
          timeoutLog,
          [
            `=== Container Run Log (TIMEOUT) ===`,
            `Timestamp: ${new Date().toISOString()}`,
            `Group: ${group.name}`,
            `Container: ${containerName}`,
            `Duration: ${duration}ms`,
            `Exit Code: ${code}`,
            `Had Streaming Output: ${hadStreamingOutput}`,
          ].join('\n'),
        );

        // Timeout after output = idle cleanup, not failure.
        // The agent already sent its response; this is just the
        // container being reaped after the idle period expired.
        if (hadStreamingOutput) {
          logger.info(
            { group: group.name, containerName, duration, code },
            'Container timed out after output (idle cleanup)',
          );
          outputChain.then(() => {
            resolve({
              status: 'success',
              result: null,
              newSessionId,
            });
          });
          return;
        }

        logger.error(
          { group: group.name, containerName, duration, code },
          'Container timed out with no output',
        );

        resolve({
          status: 'error',
          result: null,
          error: `Container timed out after ${configTimeout}ms`,
        });
        return;
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const logFile = path.join(logsDir, `container-${timestamp}.log`);
      const isVerbose =
        process.env.LOG_LEVEL === 'debug' || process.env.LOG_LEVEL === 'trace';

      const logLines = [
        `=== Container Run Log ===`,
        `Timestamp: ${new Date().toISOString()}`,
        `Group: ${group.name}`,
        `IsMain: ${input.isMain}`,
        `Duration: ${duration}ms`,
        `Exit Code: ${code}`,
        `Stdout Truncated: ${stdoutTruncated}`,
        `Stderr Truncated: ${stderrTruncated}`,
        ``,
      ];

      const isError = code !== 0;

      if (isVerbose || isError) {
        // On error, log input metadata only — not the full prompt.
        // Full input is only included at verbose level to avoid
        // persisting user conversation content on every non-zero exit.
        if (isVerbose) {
          logLines.push(`=== Input ===`, JSON.stringify(input, null, 2), ``);
        } else {
          logLines.push(
            `=== Input Summary ===`,
            `Prompt length: ${input.prompt.length} chars`,
            `Session ID: ${input.sessionId || 'new'}`,
            ``,
          );
        }
        logLines.push(
          `=== Container Args ===`,
          containerArgs.join(' '),
          ``,
          `=== Mounts ===`,
          mounts
            .map(
              (m) =>
                `${m.hostPath} -> ${m.containerPath}${m.readonly ? ' (ro)' : ''}`,
            )
            .join('\n'),
          ``,
          `=== Stderr${stderrTruncated ? ' (TRUNCATED)' : ''} ===`,
          stderr,
          ``,
          `=== Stdout${stdoutTruncated ? ' (TRUNCATED)' : ''} ===`,
          stdout,
        );
      } else {
        logLines.push(
          `=== Input Summary ===`,
          `Prompt length: ${input.prompt.length} chars`,
          `Session ID: ${input.sessionId || 'new'}`,
          ``,
          `=== Mounts ===`,
          mounts
            .map((m) => `${m.containerPath}${m.readonly ? ' (ro)' : ''}`)
            .join('\n'),
          ``,
        );
      }

      fs.writeFileSync(logFile, logLines.join('\n'));
      logger.debug({ logFile, verbose: isVerbose }, 'Container log written');

      if (code !== 0) {
        logger.error(
          {
            group: group.name,
            code,
            duration,
            stderr,
            stdout,
            logFile,
          },
          'Container exited with error',
        );

        resolve({
          status: 'error',
          result: null,
          error: `Container exited with code ${code}: ${stderr.slice(-200)}`,
        });
        return;
      }

      // Streaming mode: wait for output chain to settle, return completion marker
      if (onOutput) {
        outputChain.then(() => {
          logger.info(
            { group: group.name, duration, newSessionId },
            'Container completed (streaming mode)',
          );
          resolve({
            status: 'success',
            result: null,
            newSessionId,
          });
        });
        return;
      }

      // Legacy mode: parse the last output marker pair from accumulated stdout
      try {
        // Extract JSON between sentinel markers for robust parsing
        const startIdx = stdout.indexOf(OUTPUT_START_MARKER);
        const endIdx = stdout.indexOf(OUTPUT_END_MARKER);

        let jsonLine: string;
        if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
          jsonLine = stdout
            .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
            .trim();
        } else {
          // Fallback: last non-empty line (backwards compatibility)
          const lines = stdout.trim().split('\n');
          jsonLine = lines[lines.length - 1];
        }

        const output: ContainerOutput = JSON.parse(jsonLine);

        logger.info(
          {
            group: group.name,
            duration,
            status: output.status,
            hasResult: !!output.result,
          },
          'Container completed',
        );

        resolve(output);
      } catch (err) {
        logger.error(
          {
            group: group.name,
            stdout,
            stderr,
            error: err,
          },
          'Failed to parse container output',
        );

        resolve({
          status: 'error',
          result: null,
          error: `Failed to parse container output: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    });

    container.on('error', (err) => {
      clearTimeout(timeout);
      logger.error(
        { group: group.name, containerName, error: err },
        'Container spawn error',
      );
      resolve({
        status: 'error',
        result: null,
        error: `Container spawn error: ${err.message}`,
      });
    });
  });
}

export function writeTasksSnapshot(
  groupFolder: string,
  isMain: boolean,
  tasks: Array<{
    id: string;
    groupFolder: string;
    prompt: string;
    script?: string | null;
    schedule_type: string;
    schedule_value: string;
    status: string;
    next_run: string | null;
  }>,
): void {
  // Write filtered tasks to the group's IPC directory
  const groupIpcDir = resolveGroupIpcPath(groupFolder);
  fs.mkdirSync(groupIpcDir, { recursive: true });

  // Main sees all tasks, others only see their own
  const filteredTasks = isMain
    ? tasks
    : tasks.filter((t) => t.groupFolder === groupFolder);

  const tasksFile = path.join(groupIpcDir, 'current_tasks.json');
  fs.writeFileSync(tasksFile, JSON.stringify(filteredTasks, null, 2));
}

export interface AvailableGroup {
  jid: string;
  name: string;
  lastActivity: string;
  isRegistered: boolean;
}

/**
 * Write available groups snapshot for the container to read.
 * Only main group can see all available groups (for activation).
 * Non-main groups only see their own registration status.
 */
export function writeGroupsSnapshot(
  groupFolder: string,
  isMain: boolean,
  groups: AvailableGroup[],
  _registeredJids: Set<string>,
): void {
  const groupIpcDir = resolveGroupIpcPath(groupFolder);
  fs.mkdirSync(groupIpcDir, { recursive: true });

  // Main sees all groups; others see nothing (they can't activate groups)
  const visibleGroups = isMain ? groups : [];

  const groupsFile = path.join(groupIpcDir, 'available_groups.json');
  fs.writeFileSync(
    groupsFile,
    JSON.stringify(
      {
        groups: visibleGroups,
        lastSync: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
