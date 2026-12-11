# Tek Sync — Watch Together para Stremio (via Radmin VPN)

Assista filmes e séries sincronizados com seus amigos no **Stremio 5 (Windows)** usando **Radmin VPN**.

## Recursos

- **Abre só quando o Stremio abrir**: Fica silencioso na bandeja do Windows e exibe a janela automaticamente quando você abre o Stremio (e esconde quando fecha).
- **Conexão simples via Radmin VPN**:
  - **Host**: coloca o nome, clica em **Criar Sala** e copia o IP do Radmin (`26.x.x.x`).
  - **Amigos**: colocam o nome, colam o IP do Host e clicam em **Conectar na Sala**.
- **Clique na imagem para entrar no mesmo episódio e magnet**: Mostra a capa/miniatura, título, episódio (`T01E03`) e progresso do que cada amigo está assistindo. Clicar na imagem abre **exatamente o mesmo episódio e o mesmo magnet/stream** direto no seu Stremio já sincronizado no tempo certo.
- **Sincronização em tempo real**: Qualquer pessoa na sala pode **pausar, dar play, avançar ou voltar** sincronizado.
- **Auto-atualização pelo GitHub**: Sempre que uma nova versão for lançada nas Releases do GitHub, o Tek Sync avisa e atualiza com 1 clique — ninguém precisa ficar baixando instalador toda hora.

---

## Como instalar (para você e seus amigos)

1. Baixe o instalador `Tek-Sync-Setup-x.x.x.exe` na aba **[Releases](https://github.com/ewrabreu/tek-sync/releases/latest)** (apenas na primeira vez!).
2. Execute o instalador. O Tek Sync configura automaticamente a ponte do Stremio 5 (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`).
3. Se o Stremio já estava aberto na primeira instalação, **reinicie o Stremio uma vez**.
4. Pronto! Nas próximas atualizações, o próprio Tek Sync baixa e instala sozinho.

---

## Como lançar atualizações no GitHub

Quando quiser mandar uma atualização para todos os seus amigos:

1. Atualize a versão no `package.json` (ex: `"version": "1.0.1"`), ou rode:
   ```powershell
   npm version patch
   ```
2. Publique o novo instalador e o `latest.yml` direto no GitHub Releases com um comando:
   ```powershell
   npm run release:gh
   ```
3. Assim que seus amigos abrirem o Tek Sync (ou clicarem no botão `↻`), o app detecta a nova release, baixa automaticamente e mostra **"Atualizar agora"**!

*(Opcional: se quiser automação por GitHub Actions, há um modelo pronto em `docs/github-actions-release.yml`.)*
