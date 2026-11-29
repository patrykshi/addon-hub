# StreamHub Lite — Guia de Instalação (PC e Docker)

Rodando o **StreamHub Lite** diretamente no seu PC ou via Docker, todas as consultas aos addons saem do **seu IP residencial**, evitando bloqueios de IP de datacenter (HTTP 403/429) e quedas por troca de IP.

---

## Opção 1: Docker / Docker Compose (Recomendado)

Pré-requisito: [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows/macOS) ou Docker Engine + Compose (Linux).

1. (Opcional) Copie `.env.example` para `.env` se quiser mudar a porta ou definir `TMDB_API_KEY` / `PUBLIC_URL`.
2. Na pasta do projeto, execute:

```bash
docker compose up -d --build
```

3. Abra no navegador:

```text
http://localhost:3000/configure
```

Para ver os logs (incluindo o IP da sua rede local para TV/Celular):
```bash
docker compose logs -f
```

Para atualizar após alterações no código:
```bash
docker compose up -d --build
```

Para parar:
```bash
docker compose down
```

---

## Opção 2: Direto no PC (sem Docker)

Pré-requisito: **Node.js 22 LTS** ou superior ([nodejs.org](https://nodejs.org/)).

### Windows (1 clique)
Dê um duplo clique no arquivo **`start-windows.bat`**. Ele instala as dependências, compila a interface e inicia o servidor automaticamente em `http://localhost:3000/configure`.

### Linux / macOS
```bash
chmod +x start-linux-mac.sh
./start-linux-mac.sh
```

### Ou manualmente em qualquer sistema:
```bash
npm install
npm run build
npm start
```

---

## Instalando no Stremio / Nuvio (PC, TV e Celular)

- **No mesmo PC:** abra `http://localhost:3000/configure`, configure seus addons e clique em **Instalar no Stremio** (ou copie a URL).
- **Na Smart TV / Android TV / Celular na mesma rede Wi-Fi:**
  1. Configure tudo normalmente pelo navegador do PC em `http://localhost:3000/configure` (em `localhost`, o login com Google para Perfis na Nuvem funciona direto).
  2. Na etapa **05. Publicar & Testar**, mude o seletor **Endereço base** para **`Rede local / TV (http://192.168.x.x:3000)`**.
  3. Copie a URL gerada e cole no Stremio/Nuvio da TV ou celular.
  4. *(Dica no Windows)*: caso a TV não alcance a porta `3000`, libere a porta TCP `3000` no Firewall do Windows para redes privadas.
- **Para usar fora de casa (4G/5G) com HTTPS:**
  - Use um túnel gratuito como **Cloudflare Tunnel (`cloudflared`)** apontando para `http://localhost:3000` e defina `PUBLIC_URL="https://seu-tunel.exemplo.com"` no arquivo `.env`.

---

## Variáveis de Ambiente (`.env`)

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3000` | Porta HTTP exposta pelo servidor |
| `PUBLIC_URL` | *(vazio)* | URL pública HTTPS (ex.: Cloudflare Tunnel / domínio próprio) |
| `TMDB_API_KEY` | *(vazio)* | Chave v3 opcional do TMDB para reforçar validação em PT-BR |
| `DEFAULT_USER_CONFIG` | *(vazio)* | Config Base64URL padrão para `/manifest.json` sem perfil |
