(function () {
    const MAX_QUANTITY = 9999;
    const CATALOG_TIMEOUT_MS = 12000;
    const IMAGE_BASE_PATH = "/lojista/app_produtos";

    const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);

    function parseMoney(value) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
        const raw = String(value ?? "").trim().replace(/^R\$/i, "").replace(/\s+/g, "");
        if (!raw) return null;
        let normalized;
        if (raw.includes(",")) {
            if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})$/.test(raw)) return null;
            normalized = raw.replace(/\./g, "").replace(",", ".");
        } else if (/^\d+$/.test(raw)) {
            normalized = raw;
        } else if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) {
            normalized = raw.replace(/\./g, "");
        } else if (/^\d+\.\d{1,2}$/.test(raw)) {
            normalized = raw;
        } else {
            return null;
        }

        const parsed = Number(normalized);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }

    function cents(value) {
        return value === null ? null : Math.round(value * 100);
    }

    function formatCurrency(value) {
        return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
    }

    function getPricingBands(tiers) {
        const bands = tiers.map((tier, index) => ({
            firstQuantity: index === 0 ? 0 : tiers[index - 1].quantity + 1,
            lastQuantity: tier.quantity,
            price: tier.price,
            openEnded: index === tiers.length - 1
        }));

        return bands.reduce((merged, band) => {
            const previous = merged.at(-1);
            if (previous && cents(previous.price) === cents(band.price)) {
                previous.lastQuantity = band.lastQuantity;
                previous.openEnded = band.openEnded;
            } else {
                merged.push({ ...band });
            }
            return merged;
        }, []);
    }

    function getPricingBandLabel(band) {
        if (band.firstQuantity === 0 && band.openEnded) return "Todas as quantidades";
        if (band.openEnded) return `${band.firstQuantity} ou mais`;
        if (band.firstQuantity === 0) return `0–${band.lastQuantity}`;
        return `${band.firstQuantity}–${band.lastQuantity}`;
    }

    function getTextMarkup(value) {
        const text = String(value ?? "").trim();
        return text ? escapeHtml(text).replace(/\r?\n/g, "<br>") : "Não informado.";
    }

    function safeExternalUrl(value) {
        try {
            const raw = String(value || "").trim();
            if (!raw) return "";
            const candidate = /^(?:www\.)?[^/\s]+\.[a-z]{2,}(?:\/|$)/i.test(raw) ? `https://${raw}` : raw;
            const url = new URL(candidate, window.location.origin);
            return ["http:", "https:"].includes(url.protocol) ? url.href : "";
        } catch {
            return "";
        }
    }

    function parsePricing(product, index) {
        const raw = String(product.MOQ || "");
        const groupMatch = raw.match(/Grupo de Quantidade:\s*([^\r\n]+)/i);
        const groupName = (groupMatch && groupMatch[1].trim()) || `Produto ${product.COD_SKU_PAI || index + 1}`;
        const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const tierLinePattern = /^(\d+)\s*=\s*R\$\s*([\d.,]+)\s*\(cada\)$/i;
        const pricingLines = lines.filter(line => /(?:=|R\$)/i.test(line) && !/^Grupo de Quantidade:/i.test(line));
        const parsedLines = pricingLines.map(line => {
            const match = line.match(tierLinePattern);
            return match
                ? { quantity: Number(match[1]), price: parseMoney(match[2]) }
                : null;
        });
        const tiers = parsedLines.filter(Boolean).sort((a, b) => a.quantity - b.quantity);
        const duplicateQuantity = tiers.some((tier, tierIndex) => tierIndex > 0 && tier.quantity === tiers[tierIndex - 1].quantity);
        const invalidTier = tiers.some(tier => !Number.isInteger(tier.quantity) || tier.quantity <= 0 || tier.price === null || tier.price <= 0);
        const hasTierPricing = Boolean(groupMatch) || pricingLines.length > 0;
        const invalid = hasTierPricing && (
            pricingLines.length === 0 ||
            parsedLines.some(tier => tier === null) ||
            invalidTier ||
            duplicateQuantity
        );
        const fallbackPrice = parseMoney(product.POR);

        return {
            groupName,
            groupKey: groupName.normalize("NFKC").trim().toLocaleLowerCase("pt-BR").replace(/\s+/g, " "),
            tiers,
            bands: getPricingBands(tiers),
            invalid,
            fallbackPrice: fallbackPrice !== null && fallbackPrice > 0 ? fallbackPrice : null
        };
    }

    function productImageUrl(rawValue) {
        const raw = String(rawValue || "").trim();
        if (!raw) return "";

        try {
            if (/^(?:https?:\/\/|\/\/|(?:www\.)?[^/\s]+\.[a-z]{2,}(?:\/|$))/i.test(raw)) {
                const candidate = /^(?:www\.)?[^/\s]+\.[a-z]{2,}(?:\/|$)/i.test(raw) ? `https://${raw}` : raw;
                const url = new URL(candidate, window.location.origin);
                return ["https:", "http:"].includes(url.protocol) ? url.href : "";
            }
            if (raw.startsWith("/")) {
                const url = new URL(raw, window.location.origin);
                return url.origin === window.location.origin ? `${url.pathname}${url.search}` : "";
            }
            if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return "";
            const segments = raw.split("/");
            if (segments.some(segment => segment === "." || segment === "..")) return "";
            return `${IMAGE_BASE_PATH}/${segments.map(encodeURIComponent).join("/")}`;
        } catch {
            return "";
        }
    }

    function waitForApiConfig() {
        return new Promise((resolve, reject) => {
            const startedAt = Date.now();
            const check = () => {
                const api = window.Config?.APIS?.BD_Produtos || window.APP_CONFIG?.apis?.BD_Produtos;
                if (api) return resolve(api);
                if (Date.now() - startedAt > 5000) return reject(new Error("Configuração do catálogo indisponível."));
                window.setTimeout(check, 100);
            };
            check();
        });
    }

    function initialize(root) {
        if (!root || root.dataset.orcamentoInicializado === "true") return;
        if (!window.B2B_COMMERCIAL_POLICY) {
            const status = root.querySelector("[data-catalog-status]");
            status.textContent = "As condições comerciais não carregaram. Atualize a página ou fale com a equipe.";
            status.classList.add("orcamento-status--erro");
            return;
        }
        const COMMERCIAL_POLICY = window.B2B_COMMERCIAL_POLICY;
        root.dataset.orcamentoInicializado = "true";
        let activeSubmissionId = "";
        let requestSuccessShown = false;

        const productsGrid = root.querySelector("[data-products]");
        const catalogStatus = root.querySelector("[data-catalog-status]");
        const productCount = root.querySelector("[data-product-count]");
        const searchInput = root.querySelector("[data-search]");
        const categorySelect = root.querySelector("[data-category]");
        const cartItemsElement = root.querySelector("[data-cart-items]");
        const tierProgressElement = root.querySelector("[data-tier-progress]");
        const productDialog = root.querySelector("[data-product-dialog]");
        const productDialogContent = root.querySelector("[data-product-dialog-content]");
        const cartCountElement = root.querySelector("[data-cart-count]");
        const minimumElement = root.querySelector("[data-minimum]");
        const minimumProgress = root.querySelector("[data-minimum-progress]");
        const minimumMessage = root.querySelector("[data-minimum-message]");
        const subtotalElement = root.querySelector("[data-subtotal]");
        const shippingElement = root.querySelector("[data-shipping]");
        const boletoElement = root.querySelector("[data-total-boleto]");
        const pixElement = root.querySelector("[data-total-pix]");
        const quoteNote = root.querySelector("[data-quote-note]");
        const copyButton = root.querySelector("[data-copy]");
        const printButton = root.querySelector("[data-print]");
        const requestButton = root.querySelector("[data-request-quote]");
        const requestDialog = root.querySelector("[data-request-dialog]");
        const requestForm = root.querySelector("[data-request-form]");
        const requestStatus = root.querySelector("[data-request-status]");
        const requestSummary = root.querySelector("[data-request-summary]");
        const requestTitle = root.querySelector("[data-request-title]");
        const requestFields = root.querySelector("[data-request-fields]");
        const requestNotice = root.querySelector("[data-request-notice]");
        const requestSuccess = root.querySelector("[data-request-success]");
        const requestSuccessDetail = root.querySelector("[data-request-success-detail]");
        const requestSubmitButton = root.querySelector("[data-request-submit]");
        const requestReturnButton = root.querySelector("[data-request-return]");
        const feedback = root.querySelector("[data-feedback]");
        const mobileSummary = root.querySelector("[data-mobile-summary]");
        const mobileCount = root.querySelector("[data-mobile-count]");
        const mobileTotalLabel = root.querySelector("[data-mobile-label]");
        const mobileTotal = root.querySelector("[data-mobile-total]");
        const printContext = root.querySelector("[data-print-context]");
        const viewQuoteButton = root.querySelector("[data-view-quote]");
        const quoteSummary = root.querySelector(".orcamento-resumo");
        const minimumLabel = root.querySelector("[data-minimum-label]");
        const mobileSummaryResizeObserver = "ResizeObserver" in window
            ? new ResizeObserver(() => updateMobileSummarySpace())
            : null;

        function updateMobileSummarySpace() {
            if (mobileSummary.hidden || !window.matchMedia("(max-width: 900px)").matches) {
                document.body.style.removeProperty("--orcamento-mobile-summary-height");
                return;
            }
            const height = Math.ceil(mobileSummary.getBoundingClientRect().height);
            document.body.style.setProperty("--orcamento-mobile-summary-height", `${height}px`);
        }

        function renderPolicy() {
            const minimum = formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100);
            const freeShippingLimit = formatCurrency(COMMERCIAL_POLICY.freeShippingCents / 100);
            const standardShipping = formatCurrency(COMMERCIAL_POLICY.standardShippingCents / 100);
            const pixPercent = Math.round(COMMERCIAL_POLICY.pixDiscountRate * 100);
            const policyCopy = [
                ["[data-policy-minimum]", `${minimum} em produtos`],
                ["[data-policy-shipping]", `${standardShipping} · grátis acima de ${freeShippingLimit}`],
                ["[data-policy-payment]", `Boleto ${COMMERCIAL_POLICY.boletoTerm} ou ${pixPercent}% de desconto no PIX sobre os produtos; frete sem desconto`],
                ["[data-policy-pix-detail]", `(${pixPercent}% nos produtos)`]
            ];
            policyCopy.forEach(([selector, text]) => {
                const element = root.querySelector(selector);
                if (element) element.textContent = text;
            });
            minimumLabel.textContent = minimum;
        }

        const state = {
            products: [],
            variationsBySku: Object.create(null),
            variationsLoaded: false,
            variationsFailed: false,
            variationsPromise: null,
            cart: new Map(),
            search: "",
            category: "",
            shippingMethod: "entrega",
            pricing: null
        };

        const mixConsultant = createMixConsultant();

        function createMixConsultant() {
            const section = document.createElement("section");
            section.className = "orcamento-consultor";
            section.setAttribute("aria-labelledby", "orcamento-consultor-titulo");
            section.innerHTML = `
                <div class="orcamento-consultor__abertura" data-mix-intro>
                    <div class="orcamento-consultor__abertura-texto">
                        <p class="orcamento-eyebrow orcamento-eyebrow--dark">Ajuda rápida para escolher</p>
                        <h2 id="orcamento-consultor-titulo">Quer uma ideia de mix para sua loja?</h2>
                        <p>Conte o que quer explorar e quanto pretende investir. Vamos montar uma sugestão editável com os produtos e preços cadastrados.</p>
                        <small>Sem cadastro e sem compromisso. A sugestão não usa histórico de vendas nem disponibilidade de estoque.</small>
                    </div>
                    <div class="orcamento-consultor__abertura-acoes">
                        <button type="button" class="orcamento-consultor__botao" data-mix-start disabled>Montar uma sugestão <span aria-hidden="true">→</span></button>
                        <a href="#orcamento-catalogo-titulo">Prefiro escolher no catálogo</a>
                    </div>
                </div>
                <div class="orcamento-consultor__fluxo" data-mix-wizard hidden>
                    <div class="orcamento-consultor__progresso">
                        <span data-mix-progress-text>Etapa 1 de 3</span>
                        <div role="progressbar" aria-label="Progresso das perguntas" aria-valuemin="1" aria-valuemax="3" aria-valuenow="1" data-mix-progress>
                            <span data-mix-progress-bar></span>
                        </div>
                    </div>
                    <div class="orcamento-consultor__etapa" data-mix-step="0">
                        <fieldset class="orcamento-consultor__opcoes">
                            <legend>Como prefere começar?</legend>
                            <label><input type="radio" name="mix-style" value="enxuto"><span><strong>Com um teste mais enxuto</strong><small>Menos modelos para começar.</small></span></label>
                            <label><input type="radio" name="mix-style" value="variedade"><span><strong>Com mais variedade</strong><small>Mais modelos para comparar.</small></span></label>
                        </fieldset>
                    </div>
                    <div class="orcamento-consultor__etapa" data-mix-step="1" hidden>
                        <fieldset class="orcamento-consultor__categorias">
                            <legend>Quais linhas fazem sentido para sua loja?</legend>
                            <p>Escolha uma ou mais. Se ainda estiver decidindo, deixe em branco para explorar o catálogo todo.</p>
                            <div data-mix-category-options></div>
                        </fieldset>
                    </div>
                    <div class="orcamento-consultor__etapa" data-mix-step="2" hidden>
                        <label class="orcamento-consultor__orcamento" for="mix-budget">
                            <span>Qual é seu teto para os produtos?</span>
                            <small>Informe um valor aproximado; o frete aparece separado no orçamento.</small>
                            <span class="orcamento-consultor__valor"><span aria-hidden="true">R$</span><input id="mix-budget" type="number" min="500" max="50000" step="10" inputmode="decimal" placeholder="Ex.: 1.000" data-mix-budget></span>
                        </label>
                        <p class="orcamento-consultor__nota">O pedido mínimo atual é <strong data-mix-minimum>R$ 500,00</strong> em produtos. Se não informar um teto, usamos esse valor apenas como referência inicial.</p>
                    </div>
                    <p class="orcamento-consultor__erro" data-mix-error role="alert" hidden></p>
                    <div class="orcamento-consultor__navegacao">
                        <button type="button" class="orcamento-consultor__voltar" data-mix-back hidden>Voltar</button>
                        <button type="button" class="orcamento-consultor__botao" data-mix-next>Continuar</button>
                        <button type="button" class="orcamento-consultor__botao" data-mix-generate hidden>Ver minha sugestão <span aria-hidden="true">→</span></button>
                        <a href="#orcamento-catalogo-titulo">Pular e escolher no catálogo</a>
                    </div>
                </div>
                <div class="orcamento-consultor__resultados" data-mix-results hidden>
                    <div class="orcamento-consultor__resultado-cabecalho">
                        <div>
                            <p class="orcamento-eyebrow orcamento-eyebrow--dark">Sugestões para explorar</p>
                            <h3>Revise o mix antes de adicionar</h3>
                            <p>Os valores usam as mesmas faixas do orçamento. Ajuste quantidades; use 0 para tirar um item. Seus itens atuais serão mantidos.</p>
                        </div>
                        <button type="button" class="orcamento-consultor__editar" data-mix-edit>Editar respostas</button>
                    </div>
                    <div class="orcamento-consultor__disclaimer">A sugestão considera as categorias escolhidas, sua preferência por variedade e o teto informado. Usa os preços e faixas do catálogo carregado nesta página; o frete aparece separado. Não usa histórico de vendas nem disponibilidade de estoque. A cotação final é conferida pela equipe.</div>
                    <div class="orcamento-consultor__planos" data-mix-plans></div>
                    <p class="orcamento-consultor__status" data-mix-status role="status" aria-live="polite"></p>
                </div>
            `;

            // The site's <base href="/"> makes bare fragment links point to the homepage.
            const catalogAnchor = `${window.location.pathname}#orcamento-catalogo-titulo`;
            section.querySelectorAll('a[href="#orcamento-catalogo-titulo"]').forEach((link) => {
                link.href = catalogAnchor;
            });

            const policyCards = root.querySelector(".orcamento-regras");
            if (policyCards) policyCards.insertAdjacentElement("afterend", section);

            const intro = section.querySelector("[data-mix-intro]");
            const wizard = section.querySelector("[data-mix-wizard]");
            const results = section.querySelector("[data-mix-results]");
            const categoryOptions = section.querySelector("[data-mix-category-options]");
            const steps = [...section.querySelectorAll("[data-mix-step]")];
            const progressText = section.querySelector("[data-mix-progress-text]");
            const progress = section.querySelector("[data-mix-progress]");
            const progressBar = section.querySelector("[data-mix-progress-bar]");
            const error = section.querySelector("[data-mix-error]");
            const budgetInput = section.querySelector("[data-mix-budget]");
            const planContainer = section.querySelector("[data-mix-plans]");
            const mixStatus = section.querySelector("[data-mix-status]");
            const plans = new Map();
            let activeStep = 0;

            function track(action, parameters = {}) {
                try {
                    if (typeof window.gtag === "function") {
                        window.gtag("event", `mix_consultor_${action}`, {
                            ...parameters,
                            send_to: "G-2SYWRJ78N6"
                        });
                    }
                } catch (trackingError) {
                    console.warn("Não foi possível registrar o uso do consultor de mix:", trackingError);
                }
            }

            function renderCategoryOptions() {
                const categories = [...new Set(state.products
                    .map(product => String(product.CATEGORIA || "").trim())
                    .filter(Boolean))]
                    .sort((a, b) => a.localeCompare(b, "pt-BR"));
                categoryOptions.innerHTML = categories.map((category, index) => {
                    const count = state.products.filter(product => String(product.CATEGORIA || "").trim() === category).length;
                    return `<label class="orcamento-consultor__categoria">
                        <input type="checkbox" name="mix-category" value="${escapeHtml(category)}">
                        <span><strong>${escapeHtml(category)}</strong><small>${count} ${count === 1 ? "produto" : "produtos"}</small></span>
                    </label>`;
                }).join("");
                section.querySelector("[data-mix-start]").disabled = categories.length === 0;
            }

            function showStep(index) {
                activeStep = Math.max(0, Math.min(steps.length - 1, index));
                steps.forEach((step, stepIndex) => { step.hidden = stepIndex !== activeStep; });
                progressText.textContent = `Etapa ${activeStep + 1} de ${steps.length}`;
                progress.setAttribute("aria-valuenow", String(activeStep + 1));
                progressBar.style.width = `${Math.round(((activeStep + 1) / steps.length) * 100)}%`;
                section.querySelector("[data-mix-back]").hidden = activeStep === 0;
                section.querySelector("[data-mix-next]").hidden = activeStep === steps.length - 1;
                section.querySelector("[data-mix-generate]").hidden = activeStep !== steps.length - 1;
                error.hidden = true;
                error.textContent = "";
            }

            function calculatePlan(items) {
                const groupVolumes = new Map();
                const selected = [...items.entries()].map(([productIndex, quantity]) => ({
                    product: findProduct(productIndex),
                    quantity
                })).filter(item => item.product && item.quantity > 0);
                selected.forEach(item => {
                    const group = item.product.pricing.groupKey;
                    groupVolumes.set(group, (groupVolumes.get(group) || 0) + item.quantity);
                });

                let subtotalCents = 0;
                const lines = selected.map(item => {
                    const volume = groupVolumes.get(item.product.pricing.groupKey) || item.quantity;
                    const pricing = getLinePrice(item.product, volume);
                    if (pricing.price === null) return { ...item, volume, price: null, lineTotalCents: null };
                    const lineTotalCents = cents(pricing.price) * item.quantity;
                    subtotalCents += lineTotalCents;
                    return { ...item, volume, price: pricing.price, tierRange: pricing.tierRange, lineTotalCents };
                });
                return { lines, subtotalCents, complete: lines.length > 0 && lines.every(line => line.price !== null) };
            }

            function buildPlan(categoryNames, budgetCents, maxProducts) {
                const eligible = state.products.filter(product => {
                    const categoryMatches = categoryNames.length === 0 || categoryNames.includes(String(product.CATEGORIA || "").trim());
                    return categoryMatches && !product.pricing.invalid && getLinePrice(product, 1).price !== null;
                });
                const orderedCategories = categoryNames.length
                    ? categoryNames
                    : [...new Set(eligible.map(product => String(product.CATEGORIA || "").trim()))].sort((a, b) => a.localeCompare(b, "pt-BR"));
                const categoryQueues = orderedCategories.map(category => {
                    const products = eligible.filter(product => String(product.CATEGORIA || "").trim() === category);
                    const subcategories = [...new Set(products.map(product => String(product.SUBCATEGORIA || "").trim() || "Outros"))]
                        .sort((a, b) => a.localeCompare(b, "pt-BR"));
                    const queues = subcategories.map(subcategory => products
                        .filter(product => (String(product.SUBCATEGORIA || "").trim() || "Outros") === subcategory)
                        .sort((a, b) => {
                            const aPrice = cents(getLinePrice(a, 1).price);
                            const bPrice = cents(getLinePrice(b, 1).price);
                            return aPrice - bPrice || String(a.PRODUTO || "").localeCompare(String(b.PRODUTO || ""), "pt-BR");
                        }));
                    return { queues, subcategoryIndex: 0 };
                });
                const orderedProducts = [];
                while (categoryQueues.some(category => category.queues.some(queue => queue.length))) {
                    categoryQueues.forEach(category => {
                        let attempts = 0;
                        while (attempts < category.queues.length) {
                            const index = category.subcategoryIndex % category.queues.length;
                            category.subcategoryIndex += 1;
                            attempts += 1;
                            if (category.queues[index].length) {
                                orderedProducts.push(category.queues[index].shift());
                                break;
                            }
                        }
                    });
                }

                const items = new Map();
                let selectedProducts = [];
                orderedProducts.forEach(product => {
                    if (selectedProducts.length >= maxProducts) return;
                    const proposed = new Map(items);
                    proposed.set(product.index, 1);
                    const calculation = calculatePlan(proposed);
                    if (calculation.complete && calculation.subtotalCents <= budgetCents) {
                        items.set(product.index, 1);
                        selectedProducts.push(product);
                    }
                });

                let unitCount = selectedProducts.length;
                let canAdd = true;
                while (canAdd && unitCount < 1000) {
                    canAdd = false;
                    for (const product of selectedProducts) {
                        if (unitCount >= 1000) break;
                        const quantity = items.get(product.index) || 0;
                        if (quantity >= MAX_QUANTITY) continue;
                        const proposed = new Map(items);
                        proposed.set(product.index, quantity + 1);
                        const calculation = calculatePlan(proposed);
                        if (calculation.complete && calculation.subtotalCents <= budgetCents) {
                            items.set(product.index, quantity + 1);
                            unitCount += 1;
                            canAdd = true;
                        }
                    }
                }
                return { items, ...calculatePlan(items) };
            }

            function renderPlanCard(id, title, description, plan, baseSubtotal = null) {
                plans.set(id, plan);
                const rows = plan.lines.map(line => {
                    const image = productImageUrl(line.product.URL_IMG);
                    const imageMarkup = image
                        ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async">`
                        : `<span class="orcamento-consultor__sem-imagem" aria-hidden="true">◇</span>`;
                    return `<li class="orcamento-consultor__linha" data-mix-line>
                        ${imageMarkup}
                        <span class="orcamento-consultor__linha-info"><strong>${escapeHtml(line.product.PRODUTO || "Produto")}</strong><small>${escapeHtml(line.product.CATEGORIA || "")}${line.product.SUBCATEGORIA ? ` · ${escapeHtml(line.product.SUBCATEGORIA)}` : ""}</small><small data-mix-line-price>${formatCurrency(line.price)} / un. · ${formatCurrency(line.lineTotalCents / 100)}</small></span>
                        <label><span class="sr-only">Quantidade de ${escapeHtml(line.product.PRODUTO || "produto")}</span><input type="number" min="0" max="${MAX_QUANTITY}" step="1" inputmode="numeric" value="${line.quantity}" data-mix-quantity data-product-index="${line.product.index}"></label>
                    </li>`;
                }).join("");
                const delta = baseSubtotal === null ? "" : `<span class="orcamento-consultor__delta" data-mix-delta>${plan.subtotalCents > baseSubtotal ? `+ ${formatCurrency((plan.subtotalCents - baseSubtotal) / 100)} em produtos` : ""}</span>`;
                return `<article class="orcamento-consultor__plano" data-mix-plan="${escapeHtml(id)}">
                    <header><p class="orcamento-eyebrow orcamento-eyebrow--dark">${id === "enxuto" ? "Opção 1" : "Opção 2"}</p><h4>${escapeHtml(title)}</h4><p>${escapeHtml(description)}</p>${delta}</header>
                    <ul>${rows}</ul>
                    <div class="orcamento-consultor__totais">
                        <div><span>Produtos</span><strong data-mix-subtotal>${formatCurrency(plan.subtotalCents / 100)}</strong></div>
                        <div><span>Frete estimado para entrega</span><strong data-mix-shipping>${formatCurrency((plan.subtotalCents > COMMERCIAL_POLICY.freeShippingCents ? 0 : COMMERCIAL_POLICY.standardShippingCents) / 100)}</strong></div>
                    </div>
                    <p class="orcamento-consultor__minimo" data-mix-minimum-warning ${plan.subtotalCents >= COMMERCIAL_POLICY.minimumOrderCents ? "hidden" : ""}>
                        <span data-mix-minimum-copy>${plan.subtotalCents < COMMERCIAL_POLICY.minimumOrderCents ? `Esta sugestão fica em ${formatCurrency(plan.subtotalCents / 100)}: faltam ${formatCurrency((COMMERCIAL_POLICY.minimumOrderCents - plan.subtotalCents) / 100)} para o pedido mínimo de ${formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100)}. Ajuste quantidades, altere o teto ou siga pelo catálogo.` : ""}</span>
                        <a href="${escapeHtml(catalogAnchor)}" data-mix-catalog-link>Escolher produtos no catálogo</a>
                    </p>
                    <p class="orcamento-consultor__limite" data-mix-ceiling-warning hidden>Esse ajuste passa do teto de <span data-mix-ceiling-label>${formatCurrency((plan.ceilingCents || 0) / 100)}</span>. Reduza as quantidades ou edite o teto informado.</p>
                    <button type="button" class="orcamento-consultor__botao orcamento-consultor__usar" data-mix-use="${escapeHtml(id)}">${plan.subtotalCents < COMMERCIAL_POLICY.minimumOrderCents ? "Adicionar mix parcial ao orçamento" : "Adicionar este mix ao orçamento"}</button>
                </article>`;
            }

            function updatePlanCard(card) {
                const id = card.dataset.mixPlan;
                const plan = plans.get(id);
                if (!plan) return;
                let validQuantities = true;
                card.querySelectorAll("[data-mix-quantity]").forEach(input => {
                    const raw = input.valueAsNumber;
                    const quantity = input.value.trim() === "" ? 0 : raw;
                    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
                        input.setAttribute("aria-invalid", "true");
                        validQuantities = false;
                        return;
                    }
                    input.removeAttribute("aria-invalid");
                    const productIndex = Number(input.dataset.productIndex);
                    if (quantity === 0) plan.items.delete(productIndex);
                    else plan.items.set(productIndex, quantity);
                    input.closest("[data-mix-line]")?.classList.toggle("orcamento-consultor__linha--removida", quantity === 0);
                });
                Object.assign(plan, calculatePlan(plan.items));
                card.querySelectorAll("[data-mix-line]").forEach(row => {
                    const productIndex = Number(row.querySelector("[data-mix-quantity]")?.dataset.productIndex);
                    const line = plan.lines.find(item => item.product.index === productIndex);
                    row.querySelector("[data-mix-line-price]").textContent = line
                        ? `${formatCurrency(line.price)} / un. · ${formatCurrency(line.lineTotalCents / 100)}`
                        : "Removido do mix";
                });
                card.querySelector("[data-mix-subtotal]").textContent = formatCurrency(plan.subtotalCents / 100);
                const shippingCents = plan.subtotalCents > COMMERCIAL_POLICY.freeShippingCents ? 0 : COMMERCIAL_POLICY.standardShippingCents;
                card.querySelector("[data-mix-shipping]").textContent = formatCurrency(shippingCents / 100);
                const belowMinimum = plan.subtotalCents < COMMERCIAL_POLICY.minimumOrderCents;
                const aboveCeiling = plan.subtotalCents > plan.ceilingCents;
                const minimumWarning = card.querySelector("[data-mix-minimum-warning]");
                minimumWarning.hidden = !belowMinimum;
                minimumWarning.querySelector("[data-mix-minimum-copy]").textContent = belowMinimum
                    ? `Esta sugestão fica em ${formatCurrency(plan.subtotalCents / 100)}: faltam ${formatCurrency((COMMERCIAL_POLICY.minimumOrderCents - plan.subtotalCents) / 100)} para o pedido mínimo de ${formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100)}. Ajuste quantidades, altere o teto ou siga pelo catálogo.`
                    : "";
                card.querySelector("[data-mix-ceiling-label]").textContent = formatCurrency(plan.ceilingCents / 100);
                card.querySelector("[data-mix-ceiling-warning]").hidden = !aboveCeiling;
                const useButton = card.querySelector("[data-mix-use]");
                useButton.textContent = belowMinimum ? "Adicionar mix parcial ao orçamento" : "Adicionar este mix ao orçamento";
                useButton.disabled = !validQuantities || plan.lines.length === 0 || !plan.complete || aboveCeiling;
                updateMixDelta();
            }

            function updateMixDelta() {
                const base = plans.get("enxuto");
                const broader = plans.get("amplo");
                const deltaElement = planContainer.querySelector("[data-mix-delta]");
                if (!base || !broader || !deltaElement) return;
                const difference = broader.subtotalCents - base.subtotalCents;
                deltaElement.textContent = difference > 0 ? `+ ${formatCurrency(difference / 100)} em produtos em relação à opção 1` : "";
            }

            function generateSuggestions() {
                const style = section.querySelector('input[name="mix-style"]:checked')?.value;
                if (!style) {
                    error.textContent = "Escolha se prefere começar com um teste enxuto ou com mais variedade.";
                    error.hidden = false;
                    showStep(0);
                    return;
                }
                const rawBudget = budgetInput.value.trim();
                const typedBudget = rawBudget === "" ? null : Number(budgetInput.value);
                if (typedBudget !== null && (!Number.isFinite(typedBudget) || typedBudget < COMMERCIAL_POLICY.minimumOrderCents / 100 || typedBudget > 50000)) {
                    error.textContent = `Informe pelo menos ${formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100)} em produtos e no máximo R$ 50.000,00, ou deixe em branco.`;
                    error.hidden = false;
                    return;
                }
                const budgetCents = typedBudget === null ? COMMERCIAL_POLICY.minimumOrderCents : Math.round(typedBudget * 100);
                const categories = [...section.querySelectorAll('input[name="mix-category"]:checked')].map(input => input.value);
                const compactMax = style === "enxuto" ? 4 : 5;
                const widerMax = style === "enxuto" ? 7 : 8;
                const compactTarget = typedBudget === null
                    ? COMMERCIAL_POLICY.minimumOrderCents
                    : Math.max(COMMERCIAL_POLICY.minimumOrderCents, Math.floor((budgetCents * 0.65) / 1000) * 1000);
                let compactPlan = buildPlan(categories, compactTarget, compactMax);
                let compactDescription = typedBudget === null
                    ? "Uma combinação para começar perto do pedido mínimo atual."
                    : "Uma combinação mais contida, sem usar automaticamente todo o teto informado.";
                if (!compactPlan.complete || compactPlan.subtotalCents < COMMERCIAL_POLICY.minimumOrderCents) {
                    // Tight ceilings can need extra SKUs to land between the minimum and the
                    // ceiling after unit-price tier changes (for example, exactly R$ 500).
                    compactPlan = buildPlan(categories, budgetCents, state.products.length);
                    if (compactPlan.complete && compactPlan.subtotalCents >= COMMERCIAL_POLICY.minimumOrderCents) {
                        compactDescription = "Ajustamos a variedade para alcançar o pedido mínimo sem passar do teto informado.";
                    } else if (compactPlan.complete && compactPlan.lines.length > compactMax) {
                        compactDescription = "Ampliamos a variedade para aproveitar o teto informado; confira abaixo a diferença para o pedido mínimo.";
                    }
                }
                const broaderPlan = typedBudget === null ? null : buildPlan(categories, budgetCents, widerMax);
                compactPlan.ceilingCents = budgetCents;
                if (broaderPlan) broaderPlan.ceilingCents = budgetCents;

                if (!compactPlan.complete || compactPlan.lines.length === 0) {
                    error.textContent = "Não encontramos uma combinação de produtos com preço disponível dentro desse teto. Amplie o teto ou escolha os produtos manualmente.";
                    error.hidden = false;
                    return;
                }

                const showBroader = broaderPlan && broaderPlan.complete && broaderPlan.lines.length > compactPlan.lines.length &&
                    broaderPlan.subtotalCents - compactPlan.subtotalCents >= 7500;
                plans.clear();
                planContainer.innerHTML = renderPlanCard(
                    "enxuto",
                    "Um primeiro teste",
                    compactDescription,
                    compactPlan
                ) + (showBroader
                    ? renderPlanCard("amplo", "Mais variedade", "Inclui mais modelos; confira o valor adicional antes de escolher.", broaderPlan, compactPlan.subtotalCents)
                    : "");
                intro.hidden = true;
                wizard.hidden = true;
                results.hidden = false;
                mixStatus.textContent = "";
                track("sugerido", { mix_opcoes: showBroader ? 2 : 1, mix_produtos: compactPlan.lines.length });
                results.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
            }

            section.addEventListener("click", event => {
                const startButton = event.target.closest("[data-mix-start]");
                if (startButton) {
                    if (startButton.disabled) return;
                    intro.hidden = true;
                    wizard.hidden = false;
                    results.hidden = true;
                    showStep(0);
                    track("iniciado");
                    steps[0].querySelector("input")?.focus();
                    return;
                }
                if (event.target.closest("[data-mix-back]")) {
                    showStep(activeStep - 1);
                    return;
                }
                if (event.target.closest("[data-mix-next]")) {
                    if (activeStep === 0 && !section.querySelector('input[name="mix-style"]:checked')) {
                        error.textContent = "Escolha uma das opções para continuar.";
                        error.hidden = false;
                        return;
                    }
                    showStep(activeStep + 1);
                    steps[activeStep].querySelector("input")?.focus();
                    return;
                }
                if (event.target.closest("[data-mix-generate]")) {
                    generateSuggestions();
                    return;
                }
                if (event.target.closest("[data-mix-edit]")) {
                    results.hidden = true;
                    wizard.hidden = false;
                    showStep(0);
                    steps[0].querySelector('input[name="mix-style"]:checked')?.focus();
                    return;
                }
                const useButton = event.target.closest("[data-mix-use]");
                if (!useButton) return;
                const plan = plans.get(useButton.dataset.mixUse);
                if (!plan || !plan.items.size) return;
                const additions = [...plan.items.entries()].map(([productIndex, quantity]) => ({ product: findProduct(productIndex), quantity }));
                if (additions.some(item => !item.product || (state.cart.get(item.product.key)?.quantity || 0) + item.quantity > MAX_QUANTITY)) {
                    mixStatus.textContent = `Alguma quantidade excede o limite de ${MAX_QUANTITY} por produto. Reduza as quantidades antes de adicionar.`;
                    return;
                }
                additions.forEach(({ product, quantity }) => {
                    const current = state.cart.get(product.key)?.quantity || 0;
                    state.cart.set(product.key, { product, quantity: current + quantity });
                });
                renderCart();
                const unitsAdded = additions.reduce((sum, item) => sum + item.quantity, 0);
                mixStatus.textContent = `Mix adicionado: ${additions.length} ${additions.length === 1 ? "produto" : "produtos"} e ${unitsAdded} ${unitsAdded === 1 ? "unidade" : "unidades"}. Seus itens anteriores foram mantidos; ajuste o orçamento quando quiser.`;
                track("adicionado", { mix_tipo: useButton.dataset.mixUse, mix_produtos: additions.length, mix_unidades: unitsAdded });
                quoteSummary.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
            });

            planContainer.addEventListener("change", event => {
                if (!event.target.matches("[data-mix-quantity]")) return;
                const card = event.target.closest("[data-mix-plan]");
                if (card) updatePlanCard(card);
            });

            section.querySelector("[data-mix-minimum]").textContent = formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100);
            return { renderCategoryOptions };
        }

        function setStatus(message, type = "") {
            catalogStatus.className = `orcamento-status${type ? ` orcamento-status--${type}` : ""}`;
            catalogStatus.textContent = message;
        }

        function buildCategories() {
            const categories = [...new Set(state.products.map(product => String(product.CATEGORIA || "").trim()).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b, "pt-BR"));
            categorySelect.innerHTML = `<option value="">Todas as categorias</option>${categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")}`;
        }

        function priceDescription(product) {
            if (product.pricing.invalid) return "A faixa de preço cadastrada precisa ser confirmada com a equipe.";
            if (!product.pricing.tiers.length) {
                return product.pricing.fallbackPrice === null
                    ? "Preço por confirmar com a equipe."
                    : `Preço cadastrado: ${formatCurrency(product.pricing.fallbackPrice)} por unidade.`;
            }
            const priceBands = product.pricing.bands.map(band =>
                `${getPricingBandLabel(band)}: ${formatCurrency(band.price)}`
            );
            return `Faixas do grupo por unidade: ${priceBands.join(" · ")}`;
        }

        function normalizedFacet(value) {
            return String(value || "").trim().normalize("NFKC").toLocaleLowerCase("pt-BR");
        }

        function loadProductVariations() {
            if (state.variationsLoaded) return Promise.resolve();
            if (state.variationsPromise) return state.variationsPromise;

            state.variationsPromise = (async () => {
                const apiUrl = await waitForApiConfig();
                const variationsUrl = new URL(apiUrl, window.location.origin);
                variationsUrl.searchParams.set("tipo", "variacoes");
                const controller = new AbortController();
                const timeoutId = window.setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
                try {
                    const response = await fetch(variationsUrl, { signal: controller.signal });
                    if (!response.ok) throw new Error(`Falha ao carregar variações (HTTP ${response.status}).`);
                    const variations = await response.json();
                    if (!Array.isArray(variations)) throw new Error("A lista de variações não veio como uma lista.");

                    const variationsBySku = Object.create(null);
                    variations.forEach(variation => {
                        const sku = String(variation.COD_SKU_PAI || "").trim().toLocaleUpperCase("pt-BR");
                        if (!sku || !String(variation.VARIACAO || "").trim()) return;
                        (variationsBySku[sku] ||= []).push(variation);
                    });
                    state.variationsBySku = variationsBySku;
                    state.variationsLoaded = true;
                } finally {
                    window.clearTimeout(timeoutId);
                }
            })().catch(error => {
                console.warn("Não foi possível carregar as variações do produto:", error);
                state.variationsFailed = true;
                state.variationsLoaded = true;
            });

            return state.variationsPromise;
        }

        function renderVariations(product) {
            if (!state.variationsLoaded) return "<p>Carregando variações…</p>";
            if (state.variationsFailed) return "<p>Não foi possível carregar as variações agora.</p>";

            const sku = String(product.COD_SKU_PAI || "").trim().toLocaleUpperCase("pt-BR");
            const variations = state.variationsBySku[sku] || [];
            if (!variations.length) return "<p>Nenhuma variação cadastrada.</p>";

            return "<ul class=\"orcamento-produto-dialog__variacoes\">" + variations.map(variation => {
                const image = productImageUrl(variation.URL_IMG);
                const name = String(variation.VARIACAO || "").trim();
                const type = String(variation.TIPO_VARIACAO || "Variação").trim();
                const imageMarkup = image
                    ? "<img src=\"" + escapeHtml(image) + "\" alt=\"\" loading=\"lazy\" decoding=\"async\">"
                    : "";
                const skuMarkup = String(variation.COD_SKU || "").trim()
                    ? "<small>SKU " + escapeHtml(variation.COD_SKU) + "</small>"
                    : "";
                return "<li>" + imageMarkup + "<span><strong>" + escapeHtml(type) + ":</strong> " + escapeHtml(name) + skuMarkup + "</span></li>";
            }).join("") + "</ul>";
        }

        function openProductDialog(index) {
            const product = findProduct(index);
            if (!product || !productDialog || !productDialogContent) return;

            const image = productImageUrl(product.URL_IMG);
            const imageMarkup = image
                ? "<img src=\"" + escapeHtml(image) + "\" alt=\"" + escapeHtml(product.PRODUTO || "Produto") + "\" decoding=\"async\">"
                : "<span class=\"orcamento-produto__sem-imagem\" aria-hidden=\"true\">◇</span>";
            const details = [
                ["Categoria", product.CATEGORIA],
                ["Subcategoria", product.SUBCATEGORIA],
                ["SKU Pai", product.COD_SKU_PAI],
                ["De", product.DE],
                ["Por", product.POR],
                ["Peso (g)", product.PESO],
                ["Grupo de preço", product.pricing.groupName]
            ];
            const detailMarkup = details.map(([label, value]) =>
                "<div><dt>" + escapeHtml(label) + "</dt><dd>" + getTextMarkup(value) + "</dd></div>"
            ).join("");
            const tierMarkup = product.pricing.invalid
                ? "<p class=\"orcamento-produto-dialog__pendente\">A tabela deste produto precisa ser confirmada pela equipe.</p>"
                : product.pricing.tiers.length
                    ? "<ul class=\"orcamento-produto-dialog__faixas\">" + product.pricing.bands.map(band =>
                        "<li><span>" + escapeHtml(getPricingBandLabel(band)) + " unidades</span><strong>" + formatCurrency(band.price) + " / un.</strong></li>"
                    ).join("") + "</ul>"
                    : "<p>" + (product.pricing.fallbackPrice === null ? "Preço a confirmar com a equipe." : "Preço cadastrado: " + formatCurrency(product.pricing.fallbackPrice) + " por unidade.") + "</p>";
            const videoUrl = safeExternalUrl(product.URL_VIDEO);
            const descriptionMarkup = [
                ["Itens inclusos", product.ITENS_INCLUSOS],
                ["Características", product.CARACTERISTICAS],
                ["Descrição", product.DESCRICAO]
            ].map(([label, value]) =>
                "<section class=\"orcamento-produto-dialog__texto\"><h3>" + escapeHtml(label) + "</h3><p>" + getTextMarkup(value) + "</p></section>"
            ).join("");
            const subcategory = normalizedFacet(product.SUBCATEGORIA);
            const category = normalizedFacet(product.CATEGORIA);
            const relatedProducts = subcategory
                ? state.products.filter(candidate =>
                    candidate.key !== product.key &&
                    normalizedFacet(candidate.CATEGORIA) === category &&
                    normalizedFacet(candidate.SUBCATEGORIA) === subcategory
                )
                : [];
            const relatedMarkup = relatedProducts.length
                ? "<section class=\"orcamento-produto-dialog__relacionados\" aria-labelledby=\"orcamento-produto-dialog-modelos\"><h3 id=\"orcamento-produto-dialog-modelos\">Outros modelos desta subcategoria</h3><div>" + relatedProducts.map(candidate => {
                    const candidateImage = productImageUrl(candidate.URL_IMG);
                    return "<button type=\"button\" data-view-product data-product-index=\"" + candidate.index + "\" aria-label=\"Ver " + escapeHtml(candidate.PRODUTO || "produto") + "\">" +
                        (candidateImage ? "<img src=\"" + escapeHtml(candidateImage) + "\" alt=\"\" loading=\"lazy\" decoding=\"async\">" : "") +
                        "<span>" + escapeHtml(candidate.PRODUTO || "Produto") + "</span></button>";
                }).join("") + "</div></section>"
                : "<p class=\"orcamento-produto-dialog__sem-relacionados\">Confira a categoria e a subcategoria para comparar este modelo com o catálogo.</p>";

            productDialogContent.innerHTML =
                "<div class=\"orcamento-produto-dialog__cabecalho\">" +
                    "<p class=\"orcamento-eyebrow orcamento-eyebrow--dark\">Detalhes do produto</p>" +
                    "<button type=\"button\" class=\"orcamento-produto-dialog__fechar\" data-dialog-close aria-label=\"Fechar detalhes\">×</button>" +
                "</div>" +
                "<div class=\"orcamento-produto-dialog__principal\">" +
                    "<div class=\"orcamento-produto-dialog__imagem\">" + imageMarkup + "</div>" +
                    "<div class=\"orcamento-produto-dialog__informacoes\">" +
                        "<h2 id=\"orcamento-produto-dialog-titulo\">" + escapeHtml(product.PRODUTO || "Produto") + "</h2>" +
                        "<dl>" + detailMarkup + "</dl>" +
                        "<section class=\"orcamento-produto-dialog__moq\"><h3>Preço unitário / MOQ informado</h3><p>" + getTextMarkup(product.MOQ) + "</p></section>" +
                        "<section aria-labelledby=\"orcamento-produto-dialog-faixas\">" +
                            "<h3 id=\"orcamento-produto-dialog-faixas\">Preços por faixa</h3>" +
                            "<p class=\"orcamento-produto-dialog__nota\">A faixa considera o total de unidades do grupo " + escapeHtml(product.pricing.groupName) + ".</p>" +
                            tierMarkup +
                        "</section>" +
                        "<div class=\"orcamento-produto-dialog__descricoes\">" + descriptionMarkup + "</div>" +
                        "<section class=\"orcamento-produto-dialog__variacoes-secao\"><h3>Variações</h3><div data-product-variations>" + renderVariations(product) + "</div></section>" +
                        "<p class=\"orcamento-produto-dialog__video\">" + (videoUrl
                            ? "<a href=\"" + escapeHtml(videoUrl) + "\" target=\"_blank\" rel=\"noopener noreferrer\">▶ Assistir ao vídeo do produto</a>"
                            : "Nenhum vídeo informado.") + "</p>" +
                        "<div class=\"orcamento-produto-dialog__adicionar\">" +
                            "<button type=\"button\" class=\"orcamento-adicionar\" data-dialog-add-product data-product-index=\"" + product.index + "\">Adicionar 1 ao orçamento <span aria-hidden=\"true\">＋</span></button>" +
                            "<p data-dialog-feedback role=\"status\" aria-live=\"polite\"></p>" +
                        "</div>" +
                    "</div>" +
                "</div>" + relatedMarkup;
            productDialogContent.dataset.productIndex = String(product.index);
            if (!productDialog.open && typeof productDialog.showModal === "function") productDialog.showModal();
            else if (!productDialog.open) productDialog.setAttribute("open", "");
            productDialogContent.querySelector("[data-dialog-close]")?.focus();

            if (!state.variationsLoaded) {
                loadProductVariations().then(() => {
                    if (productDialogContent.dataset.productIndex !== String(product.index)) return;
                    const variationsSlot = productDialogContent.querySelector("[data-product-variations]");
                    if (variationsSlot) variationsSlot.innerHTML = renderVariations(product);
                });
            }
        }

        function renderProducts() {
            const term = state.search.toLocaleLowerCase("pt-BR");
            const filtered = state.products.filter(product => {
                const categoryMatches = !state.category || String(product.CATEGORIA || "") === state.category;
                const searchable = `${product.PRODUTO || ""} ${product.COD_SKU_PAI || ""} ${product.CATEGORIA || ""} ${product.SUBCATEGORIA || ""}`.toLocaleLowerCase("pt-BR");
                return categoryMatches && (!term || searchable.includes(term));
            });

            productCount.textContent = `${filtered.length} ${filtered.length === 1 ? "produto" : "produtos"}`;
            if (!filtered.length) {
                productsGrid.innerHTML = `<div class="orcamento-vazio"><p>Nenhum produto encontrado. Tente outro nome ou categoria.</p></div>`;
                return;
            }

            productsGrid.innerHTML = filtered.map(product => {
                const image = productImageUrl(product.URL_IMG);
                const imageMarkup = image
                    ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(product.PRODUTO || "Produto")}" loading="lazy" decoding="async">`
                    : `<span class="orcamento-produto__sem-imagem" aria-hidden="true">◇</span>`;
                return `
                    <article class="orcamento-produto" data-product-card data-product-index="${product.index}">
                        <div class="orcamento-produto__imagem">${imageMarkup}</div>
                        <div class="orcamento-produto__conteudo">
                            <p class="orcamento-produto__categoria">${escapeHtml(product.CATEGORIA || "Produto")}${product.SUBCATEGORIA ? ` · ${escapeHtml(product.SUBCATEGORIA)}` : ""}</p>
                            <h3>${escapeHtml(product.PRODUTO || "Produto")}</h3>
                            <p class="orcamento-produto__grupo">Grupo: <strong>${escapeHtml(product.pricing.groupName)}</strong></p>
                            <p class="orcamento-produto__faixas">${priceDescription(product)}</p>
                            <div class="orcamento-produto__adicionar">
                                <label class="sr-only" for="qtd-produto-${product.index}">Quantidade de ${escapeHtml(product.PRODUTO || "produto")}</label>
                                <input id="qtd-produto-${product.index}" class="orcamento-quantidade" data-add-quantity type="number" min="1" max="${MAX_QUANTITY}" step="1" value="1" inputmode="numeric" aria-describedby="qtd-produto-${product.index}-feedback">
                                <button type="button" class="orcamento-adicionar" data-add-product aria-label="Adicionar ${escapeHtml(product.PRODUTO || "produto")} ao orçamento">Adicionar <span aria-hidden="true">＋</span></button>
                            </div>
                            <p id="qtd-produto-${product.index}-feedback" class="orcamento-add-feedback" data-add-feedback role="status" aria-live="polite" aria-atomic="true"></p>
                        </div>
                    </article>`;
            }).join("");

            productsGrid.querySelectorAll("[data-product-card]").forEach(card => {
                const product = findProduct(card.dataset.productIndex);
                const imageContainer = card.querySelector(".orcamento-produto__imagem");
                if (!product || !imageContainer) return;

                const imageButton = document.createElement("button");
                imageButton.type = "button";
                imageButton.className = "orcamento-produto__ver-imagem";
                imageButton.dataset.viewProduct = "";
                imageButton.dataset.productIndex = String(product.index);
                imageButton.setAttribute("aria-label", "Ver detalhes de " + (product.PRODUTO || "produto"));
                imageContainer.replaceWith(imageButton);
                imageButton.append(imageContainer);

                const heading = card.querySelector("h3");
                const detailsButton = document.createElement("button");
                detailsButton.type = "button";
                detailsButton.className = "orcamento-produto__ver-detalhes";
                detailsButton.dataset.viewProduct = "";
                detailsButton.dataset.productIndex = String(product.index);
                detailsButton.textContent = "Ver detalhes e modelos";
                heading?.after(detailsButton);
            });
        }

        function groupQuantity(groupKey) {
            return [...state.cart.values()].reduce((sum, item) => sum + (item.product.pricing.groupKey === groupKey ? item.quantity : 0), 0);
        }

        function getLinePrice(product, quantityInGroup) {
            const bands = product.pricing.bands;
            if (product.pricing.invalid) return { price: null, tierRange: null };
            if (!bands.length) {
                return product.pricing.fallbackPrice === null
                    ? { price: null, tierRange: null }
                    : { price: product.pricing.fallbackPrice, tierRange: null };
            }

            const matchingBand = bands.find(band => band.openEnded || quantityInGroup <= band.lastQuantity);
            return matchingBand
                ? { price: matchingBand.price, tierRange: getPricingBandLabel(matchingBand) }
                : { price: null, tierRange: null };
        }

        function getCartCalculation() {
            const lines = [...state.cart.values()].map(item => {
                const volume = groupQuantity(item.product.pricing.groupKey);
                const price = getLinePrice(item.product, volume);
                return { ...item, volume, ...price };
            });
            const complete = lines.length > 0 && lines.every(line => line.price !== null);
            const partialProductCents = lines.reduce((sum, line) => sum + (line.price === null ? 0 : cents(line.price) * line.quantity), 0);
            const productCents = complete ? partialProductCents : null;
            const shippingCents = state.shippingMethod === "retirada"
                ? 0
                : (complete ? (productCents > COMMERCIAL_POLICY.freeShippingCents ? 0 : COMMERCIAL_POLICY.standardShippingCents) : null);
            const discountCents = complete ? Math.round(productCents * COMMERCIAL_POLICY.pixDiscountRate) : null;

            return {
                lines,
                complete,
                partialProductCents,
                productCents,
                shippingCents,
                discountCents,
                boletoTotalCents: productCents === null || shippingCents === null ? null : productCents + shippingCents,
                pixTotalCents: productCents === null || shippingCents === null ? null : productCents - discountCents + shippingCents
            };
        }

        function renderTierProgress(calculation) {
            const groups = new Map();
            calculation.lines.forEach(line => {
                if (line.product.pricing.invalid || line.product.pricing.bands.length < 2) return;
                const key = line.product.pricing.groupKey;
                if (!groups.has(key)) {
                    groups.set(key, {
                        key,
                        name: line.product.pricing.groupName,
                        volume: line.volume,
                        candidates: []
                    });
                }

                const bands = line.product.pricing.bands;
                const currentIndex = bands.findIndex(band => band.openEnded || line.volume <= band.lastQuantity);
                if (currentIndex < 0 || currentIndex >= bands.length - 1) return;
                const nextQuantity = bands[currentIndex + 1].firstQuantity;
                groups.get(key).candidates.push({
                    quantity: nextQuantity,
                    name: line.product.PRODUTO || "Produto",
                    price: bands[currentIndex + 1].price,
                    currentPrice: line.price,
                    product: line.product,
                    productIndex: line.product.index,
                    productKey: line.product.key
                });
            });

            const messages = [...groups.values()].map(group => {
                if (!group.candidates.length) {
                    return "<article class=\"orcamento-faixa-progresso__item orcamento-faixa-progresso__item--atingida\"><strong>" +
                        escapeHtml(group.name) + "</strong><p>Este grupo já está na última faixa de preço cadastrada.</p></article>";
                }

                const nextQuantity = Math.min(...group.candidates.map(candidate => candidate.quantity));
                const needed = nextQuantity - group.volume;
                const targets = group.candidates.filter(candidate => candidate.quantity === nextQuantity);
                const groupLines = calculation.lines.filter(line => line.product.pricing.groupKey === group.key);
                const visibleTargets = targets.slice(0, 3).map(candidate => {
                    const hasCurrentPrice = Number.isFinite(candidate.currentPrice);
                    const priceChanged = hasCurrentPrice && candidate.currentPrice !== candidate.price;
                    const hasReduction = hasCurrentPrice && candidate.currentPrice > candidate.price;
                    const previousPrice = priceChanged
                        ? "<del>" + formatCurrency(candidate.currentPrice) + "</del><span aria-hidden=\"true\">→</span>"
                        : "";
                    const reduction = hasReduction
                        ? "<small class=\"orcamento-faixa-progresso__desconto\">−" +
                            formatCurrency(candidate.currentPrice - candidate.price) + "/un. na faixa</small>"
                        : "";
                    return "<div class=\"orcamento-faixa-progresso__produto\"><span class=\"orcamento-faixa-progresso__nome\">" +
                        escapeHtml(candidate.name) + "</span><span class=\"orcamento-faixa-progresso__precos\"><span class=\"orcamento-faixa-progresso__preco\">" +
                        previousPrice + "<strong>" + formatCurrency(candidate.price) + "/un.</strong></span>" + reduction + "</span></div>";
                }).join("");
                const additionalTargets = targets.length > 3
                    ? "<p class=\"orcamento-faixa-progresso__nota\">e mais " + (targets.length - 3) + " " +
                        (targets.length - 3 === 1 ? "produto" : "produtos") + " deste grupo</p>"
                    : "";
                const progress = Math.min(100, Math.max(0, Math.round((group.volume / nextQuantity) * 100)));
                const suggestedProduct = targets.find(candidate => {
                    const currentQuantity = state.cart.get(candidate.productKey)?.quantity || 0;
                    return candidate.currentPrice > candidate.price && currentQuantity + needed <= MAX_QUANTITY;
                });
                let savingsCents = 0;
                if (suggestedProduct) {
                    groupLines.forEach(line => {
                        const nextPrice = getLinePrice(line.product, nextQuantity).price;
                        if (line.price === null || nextPrice === null) return;
                        savingsCents += line.quantity * Math.max(0, cents(line.price) - cents(nextPrice));
                    });
                    const addedUnitSavings = Math.max(0,
                        cents(suggestedProduct.currentPrice) - cents(suggestedProduct.price));
                    savingsCents += needed * addedUnitSavings;
                }
                const savings = suggestedProduct && savingsCents > 0
                    ? "<div class=\"orcamento-faixa-progresso__economia\"><span aria-hidden=\"true\">✓</span><p><strong>Você economizará " +
                        formatCurrency(savingsCents / 100) + " ao chegar a " + nextQuantity + " unidades</strong><small> no valor dos produtos deste grupo; não inclui frete nem o desconto do PIX.</small></p></div>"
                    : "";
                const progressState = progress < 34 ? "inicial" : (progress < 67 ? "medio" : "perto");
                const action = suggestedProduct
                    ? "<button type=\"button\" class=\"orcamento-faixa-progresso__cta\" data-tier-add data-product-index=\"" +
                        Number(suggestedProduct.productIndex) + "\" data-add-quantity=\"" + needed +
                        "\" aria-label=\"Adicionar " + needed + " unidades de " + escapeHtml(suggestedProduct.name) +
                        " ao orçamento e alcançar a próxima faixa\">Adicionar +" + needed + " de " +
                        escapeHtml(suggestedProduct.name) + "</button>"
                    : "<p class=\"orcamento-faixa-progresso__nota\">Ajuste as quantidades dos produtos deste grupo para chegar à próxima faixa.</p>";
                return "<article class=\"orcamento-faixa-progresso__item orcamento-faixa-progresso__item--" + progressState + "\"><div class=\"orcamento-faixa-progresso__topo\">" +
                    "<span class=\"orcamento-faixa-progresso__selo\">Próxima faixa</span><strong class=\"orcamento-faixa-progresso__falta\">Faltam " +
                    needed + " " + (needed === 1 ? "unidade" : "unidades") + "</strong></div>" +
                    "<p class=\"orcamento-faixa-progresso__mensagem\">Adicione mais <strong>" + needed + " " +
                    (needed === 1 ? "unidade" : "unidades") + " ao grupo " + escapeHtml(group.name) +
                    "</strong> para chegar à faixa de <strong>" + nextQuantity + " unidades</strong>.</p>" +
                    "<div class=\"orcamento-faixa-progresso__barra\" aria-hidden=\"true\"><span style=\"--progresso:" + progress + "%\"></span></div>" +
                    "<div class=\"orcamento-faixa-progresso__produtos\">" + visibleTargets + additionalTargets + "</div>" +
                    "<p class=\"orcamento-faixa-progresso__nota\">O preço indicado vale por unidade ao atingir essa faixa.</p>" +
                    savings + action + "</article>";
            });
            const hasNextTier = [...groups.values()].some(group => group.candidates.length);

            tierProgressElement.innerHTML = hasNextTier
                ? "<p class=\"orcamento-faixa-progresso__titulo\">Chegue à próxima faixa</p>" +
                    "<p class=\"orcamento-faixa-progresso__explicacao\">A quantidade soma somente produtos que compartilham o grupo de preço indicado.</p>" +
                    messages.join("")
                : "";
        }

        function renderCart() {
            const calculation = getCartCalculation();
            state.pricing = calculation;
            const unitCount = calculation.lines.reduce((sum, line) => sum + line.quantity, 0);
            cartCountElement.textContent = `${unitCount} ${unitCount === 1 ? "unidade" : "unidades"}`;
            copyButton.disabled = calculation.lines.length === 0;
            printButton.disabled = calculation.lines.length === 0;
            if (requestButton) requestButton.disabled = calculation.lines.length === 0 || !calculation.complete;

            if (!calculation.lines.length) {
                cartItemsElement.innerHTML = `<div class="orcamento-vazio"><span aria-hidden="true">＋</span><p>Adicione produtos para começar seu orçamento.</p></div>`;
            } else {
                cartItemsElement.innerHTML = calculation.lines.map(line => {
                    let priceDetail;
                    let lineTotal;
                    if (line.price !== null) {
                        priceDetail = line.tierRange
                            ? `Grupo ${escapeHtml(line.product.pricing.groupName)}: ${line.volume} unidades · faixa ${line.tierRange} · ${formatCurrency(line.price)}/un.`
                            : `Preço unitário cadastrado: ${formatCurrency(line.price)}.`;
                        lineTotal = formatCurrency(cents(line.price) * line.quantity / 100);
                    } else if (line.product.pricing.invalid) {
                        priceDetail = "A faixa de preço cadastrada tem dados inválidos. O cálculo foi bloqueado; confirme com a equipe.";
                        lineTotal = "A confirmar";
                    } else {
                        priceDetail = "Não há preço cadastrado para este produto; confirme com a equipe.";
                        lineTotal = "A definir";
                    }
                    const pendingClass = line.price === null ? " orcamento-item__meta--pendente" : "";
                    return `
                        <article class="orcamento-item" data-cart-item data-product-index="${line.product.index}">
                            <p class="orcamento-item__nome">${escapeHtml(line.product.PRODUTO || "Produto")}</p>
                            <div class="orcamento-item__acoes">
                                <label class="sr-only" for="qtd-carrinho-${line.product.index}">Quantidade de ${escapeHtml(line.product.PRODUTO || "produto")}</label>
                                <input id="qtd-carrinho-${line.product.index}" class="orcamento-qtd" data-cart-quantity type="number" min="1" max="${MAX_QUANTITY}" step="1" value="${line.quantity}" inputmode="numeric">
                                <button type="button" class="orcamento-item__remover" data-remove-product aria-label="Remover ${escapeHtml(line.product.PRODUTO || "produto")}">×</button>
                            </div>
                            <p class="orcamento-item__meta${pendingClass}">${priceDetail}</p>
                            <p class="orcamento-item__linha-total">${lineTotal}</p>
                        </article>`;
                }).join("");
            }

            cartItemsElement.querySelectorAll("[data-cart-item]").forEach(card => {
                const quantityInput = card.querySelector("[data-cart-quantity]");
                const name = card.querySelector(".orcamento-item__nome")?.textContent || "produto";
                const quantity = quantityInput?.valueAsNumber || 1;
                if (!quantityInput) return;

                const decreaseButton = document.createElement("button");
                decreaseButton.type = "button";
                decreaseButton.className = "orcamento-item__ajuste";
                decreaseButton.dataset.adjustCart = "menos";
                decreaseButton.disabled = quantity <= 1;
                decreaseButton.setAttribute("aria-label", "Diminuir quantidade de " + name);
                decreaseButton.textContent = "−";
                quantityInput.before(decreaseButton);

                const increaseButton = document.createElement("button");
                increaseButton.type = "button";
                increaseButton.className = "orcamento-item__ajuste";
                increaseButton.dataset.adjustCart = "mais";
                increaseButton.disabled = quantity >= MAX_QUANTITY;
                increaseButton.setAttribute("aria-label", "Aumentar quantidade de " + name);
                increaseButton.textContent = "+";
                quantityInput.after(increaseButton);

                const removeButton = card.querySelector("[data-remove-product]");
                if (removeButton) removeButton.textContent = "Remover";
            });
            renderTierProgress(calculation);
            updateTotals(calculation);
        }

        function updateTotals(calculation) {
            const hasItems = calculation.lines.length > 0;
            const unitCount = calculation.lines.reduce((sum, line) => sum + line.quantity, 0);
            const displayedSubtotal = calculation.complete
                ? formatCurrency(calculation.productCents / 100)
                : (hasItems && calculation.partialProductCents ? `Parcial: ${formatCurrency(calculation.partialProductCents / 100)}` : "Aguardando faixa");
            subtotalElement.textContent = hasItems ? displayedSubtotal : formatCurrency(0);
            shippingElement.textContent = !hasItems
                ? "—"
                : calculation.shippingCents === null
                    ? "Aguardando faixa"
                    : calculation.shippingCents === 0
                        ? "Grátis"
                        : formatCurrency(calculation.shippingCents / 100);
            boletoElement.textContent = calculation.boletoTotalCents === null ? "—" : formatCurrency(calculation.boletoTotalCents / 100);
            pixElement.textContent = calculation.pixTotalCents === null ? "—" : formatCurrency(calculation.pixTotalCents / 100);

            const progressCents = calculation.complete ? calculation.productCents : calculation.partialProductCents;
            const progressPercent = Math.min(100, Math.max(0, (progressCents / COMMERCIAL_POLICY.minimumOrderCents) * 100));
            minimumProgress.style.width = `${progressPercent}%`;
            minimumElement.classList.remove("orcamento-minimo--atingido", "orcamento-minimo--incompleto");

            if (!hasItems) {
                minimumMessage.textContent = "Adicione produtos para ver o progresso do pedido mínimo.";
            } else if (!calculation.complete) {
                minimumElement.classList.add("orcamento-minimo--incompleto");
                minimumMessage.textContent = calculation.lines.some(line => line.product.pricing.invalid)
                    ? "Há uma faixa de preço inválida ou incompleta. O total está bloqueado até a equipe confirmar os dados."
                    : "Há produto sem preço cadastrado. O total está bloqueado até a equipe confirmar os dados.";
            } else if (calculation.productCents >= COMMERCIAL_POLICY.minimumOrderCents) {
                minimumElement.classList.add("orcamento-minimo--atingido");
                minimumMessage.textContent = "Pedido mínimo atingido. O mínimo considera apenas os produtos.";
            } else {
                const remaining = COMMERCIAL_POLICY.minimumOrderCents - calculation.productCents;
                minimumMessage.textContent = `Faltam ${formatCurrency(remaining / 100)} em produtos para atingir o pedido mínimo.`;
            }

            if (!hasItems) {
                quoteNote.classList.remove("orcamento-observacao--alerta");
                quoteNote.textContent = "Os valores são uma simulação com base na tabela atual. A cotação final é confirmada pela equipe antes do pedido.";
            } else if (!calculation.complete) {
                quoteNote.classList.add("orcamento-observacao--alerta");
                quoteNote.textContent = "Ainda não há total confiável porque falta um preço válido na tabela. Confirme os dados com a equipe.";
            } else {
                quoteNote.classList.remove("orcamento-observacao--alerta");
                quoteNote.textContent = `Simulação baseada na tabela atual. O desconto de ${Math.round(COMMERCIAL_POLICY.pixDiscountRate * 100)}% do PIX foi aplicado aos produtos; o frete não recebe desconto. A cotação final é confirmada pela equipe antes do pedido.`;
            }

            const quantityText = `${unitCount} ${unitCount === 1 ? "unidade" : "unidades"}`;
            mobileCount.textContent = `${quantityText} no orçamento`;
            mobileTotalLabel.textContent = !hasItems || !calculation.complete
                ? "Total no boleto"
                : calculation.productCents < COMMERCIAL_POLICY.minimumOrderCents
                    ? "Pedido abaixo do mínimo"
                    : "Total no boleto";
            mobileTotal.textContent = !hasItems
                ? "R$ 0,00"
                : calculation.complete
                    ? formatCurrency(calculation.boletoTotalCents / 100)
                    : "Total a confirmar";
            mobileSummary.hidden = !hasItems;
            document.body.classList.toggle("orcamento-com-itens", hasItems);
            updateMobileSummarySpace();

            const receiving = state.shippingMethod === "retirada"
                ? "Retirada no local, sem frete, a combinar com a equipe"
                : `Entrega com frete ${calculation.shippingCents === null ? "a confirmar" : calculation.shippingCents === 0 ? "grátis" : formatCurrency(calculation.shippingCents / 100)}`;
            const shippingRule = state.shippingMethod === "retirada"
                ? "A retirada não tem custo de frete."
                : `Frete fixo de ${formatCurrency(COMMERCIAL_POLICY.standardShippingCents / 100)}; grátis em compras acima de ${formatCurrency(COMMERCIAL_POLICY.freeShippingCents / 100)}.`;
            printContext.textContent = `${receiving}. ${shippingRule} Pagamento: boleto ${COMMERCIAL_POLICY.boletoTerm}, sem desconto; PIX com ${Math.round(COMMERCIAL_POLICY.pixDiscountRate * 100)}% de desconto nos produtos, sem desconto no frete.`;
        }

        function getQuoteText() {
            const calculation = state.pricing || getCartCalculation();
            const lines = ["SIMULAÇÃO DE ORÇAMENTO — COVIL DO JABUTI", ""];
            calculation.lines.forEach(line => {
                const unit = line.price === null ? "preço a confirmar" : `${formatCurrency(line.price)} por unidade`;
                lines.push(`• ${line.product.PRODUTO} — ${line.quantity} un. — ${unit}`);
                lines.push(`  Grupo ${line.product.pricing.groupName}: ${line.volume} unidades${line.tierRange ? ` (faixa ${line.tierRange})` : ""}`);
            });
            lines.push("");

            if (!calculation.complete) {
                lines.push("Subtotal e total: aguardando confirmação dos preços cadastrados.");
            } else {
                lines.push(`Produtos: ${formatCurrency(calculation.productCents / 100)}`);
                lines.push(`Frete: ${calculation.shippingCents === 0 ? "Grátis" : formatCurrency(calculation.shippingCents / 100)}`);
                lines.push(`Total no boleto: ${formatCurrency(calculation.boletoTotalCents / 100)}`);
                lines.push(`Total no PIX (${Math.round(COMMERCIAL_POLICY.pixDiscountRate * 100)}% de desconto nos produtos): ${formatCurrency(calculation.pixTotalCents / 100)}`);
                lines.push(calculation.productCents >= COMMERCIAL_POLICY.minimumOrderCents ? `Pedido mínimo de ${formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100)} atingido.` : `Atenção: simulação abaixo do pedido mínimo de ${formatCurrency(COMMERCIAL_POLICY.minimumOrderCents / 100)} em produtos.`);
            }

            lines.push(`Pagamento: boleto ${COMMERCIAL_POLICY.boletoTerm}, sem desconto; PIX com ${Math.round(COMMERCIAL_POLICY.pixDiscountRate * 100)}% de desconto nos produtos, sem desconto no frete.`);
            lines.push(`Recebimento: ${state.shippingMethod === "retirada" ? "Retirada grátis, a combinar com a equipe" : `Entrega (${formatCurrency(COMMERCIAL_POLICY.standardShippingCents / 100)}; grátis acima de ${formatCurrency(COMMERCIAL_POLICY.freeShippingCents / 100)})`}.`);
            lines.push("Valores estimados com base na tabela atual. A cotação final depende de confirmação da equipe.");
            return lines.join("\n");
        }

        async function copyQuote() {
            try {
                await navigator.clipboard.writeText(getQuoteText());
                feedback.textContent = "Orçamento copiado. Você pode colar onde quiser.";
            } catch {
                const helper = document.createElement("textarea");
                helper.value = getQuoteText();
                helper.setAttribute("readonly", "");
                helper.style.position = "fixed";
                helper.style.opacity = "0";
                document.body.appendChild(helper);
                helper.select();
                const copied = document.execCommand("copy");
                helper.remove();
                feedback.textContent = copied ? "Orçamento copiado. Você pode colar onde quiser." : "Não foi possível copiar. Tente imprimir ou salvar em PDF.";
            }
        }

        function updateRequestChannel() {
            const channel = requestForm.elements.channel.value;
            const whatsappField = requestForm.querySelector("[data-request-whatsapp]");
            const emailField = requestForm.querySelector("[data-request-email]");
            const whatsappInput = requestForm.elements.whatsapp;
            const emailInput = requestForm.elements.email;
            const useWhatsApp = channel === "whatsapp";
            whatsappField.hidden = !useWhatsApp;
            emailField.hidden = useWhatsApp;
            whatsappInput.required = useWhatsApp;
            emailInput.required = !useWhatsApp;
        }

        function resetRequestSuccess() {
            if (!requestSuccessShown) return;
            requestSuccessShown = false;
            requestTitle.textContent = "Peça para nossa equipe entrar em contato";
            requestFields.hidden = false;
            requestNotice.hidden = false;
            requestStatus.hidden = false;
            requestSuccess.hidden = true;
            requestSubmitButton.hidden = false;
            requestReturnButton.textContent = "Continuar no orçamento";
            requestReturnButton.classList.remove("orcamento-botao--pedido");
            requestForm.reset();
            updateRequestChannel();
        }

        function createSubmissionId() {
            if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
            return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        }

        function getAttribution() {
            const params = new URLSearchParams(window.location.search);
            return Object.fromEntries(["gclid", "utm_source", "utm_medium", "utm_campaign"].map(key => [key, params.get(key) || ""]));
        }

        function buildQuoteRequest() {
            const calculation = state.pricing || getCartCalculation();
            return {
                submissionId: activeSubmissionId || (activeSubmissionId = createSubmissionId()),
                customer: {
                    name: requestForm.elements.name.value.trim(),
                    store: requestForm.elements.store.value.trim(),
                    whatsapp: requestForm.elements.whatsapp.value.trim(),
                    email: requestForm.elements.email.value.trim(),
                    cityState: requestForm.elements.cityState.value.trim(),
                    channel: requestForm.elements.channel.value
                },
                contactAllowed: requestForm.elements.contactAllowed.checked,
                consentText: "Autorizo a equipe do Covil do Jabuti a entrar em contato sobre este orçamento pelo canal escolhido.",
                honeypot: requestForm.elements.website.value,
                attribution: getAttribution(),
                quote: {
                    shippingMethod: state.shippingMethod,
                    policy: {
                        minimumOrderCents: COMMERCIAL_POLICY.minimumOrderCents,
                        freeShippingCents: COMMERCIAL_POLICY.freeShippingCents,
                        standardShippingCents: COMMERCIAL_POLICY.standardShippingCents,
                        pixDiscountBasisPoints: Math.round(COMMERCIAL_POLICY.pixDiscountRate * 10000),
                        boletoTerm: COMMERCIAL_POLICY.boletoTerm
                    },
                    items: calculation.lines.map(line => ({
                        name: String(line.product.PRODUTO || "Produto"),
                        sku: String(line.product.COD_SKU_PAI || ""),
                        category: String(line.product.CATEGORIA || ""),
                        group: String(line.product.pricing.groupName || ""),
                        groupQuantity: line.volume,
                        priceBand: String(line.tierRange || ""),
                        quantity: line.quantity,
                        unitPriceCents: cents(line.price)
                    }))
                }
            };
        }

        async function submitQuoteRequest(event) {
            event.preventDefault();
            updateRequestChannel();
            if (!requestForm.reportValidity()) return;

            const endpoint = window.B2B_CRM_QUOTE_ENDPOINT;
            if (!endpoint) {
                requestStatus.className = "orcamento-pedido-status orcamento-pedido-status--erro";
                requestStatus.textContent = "O envio ao CRM não está configurado. Fale com a equipe pelo WhatsApp.";
                return;
            }

            const submitButton = requestForm.querySelector("[data-request-submit]");
            const controller = new AbortController();
            const timeout = window.setTimeout(() => controller.abort(), 15000);
            submitButton.disabled = true;
            submitButton.textContent = "Enviando…";
            requestStatus.className = "orcamento-pedido-status";
            requestStatus.textContent = "Enviando sua solicitação com o resumo do orçamento…";
            try {
                const response = await fetch(endpoint, {
                    method: "POST",
                    mode: "cors",
                    credentials: "omit",
                    headers: { "Content-Type": "text/plain;charset=UTF-8" },
                    body: JSON.stringify(buildQuoteRequest()),
                    signal: controller.signal
                });
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.ok !== true) throw new Error("A solicitação não foi confirmada pelo CRM.");
                const preferredChannel = requestForm.elements.channel.value === "email" ? "e-mail" : "WhatsApp";
                requestSuccessDetail.textContent = "Recebemos seu orçamento e o pedido de contato. Nossa equipe entrará em contato por " + preferredChannel + ".";
                requestTitle.textContent = "Solicitação enviada com sucesso";
                requestFields.hidden = true;
                requestNotice.hidden = true;
                requestStatus.hidden = true;
                requestSuccess.hidden = false;
                requestSubmitButton.hidden = true;
                requestReturnButton.textContent = "Voltar ao orçamento";
                requestReturnButton.classList.add("orcamento-botao--pedido");
                requestForm.reset();
                updateRequestChannel();
                activeSubmissionId = "";
                requestSuccessShown = true;
                if (typeof window.covilTrackLeadConversion === "function") window.covilTrackLeadConversion("lojista_orcamento", "Pedido de contato do orcamento");
                requestSuccess.focus({ preventScroll: true });
            } catch (error) {
                requestStatus.className = "orcamento-pedido-status orcamento-pedido-status--erro";
                requestStatus.textContent = error.name === "AbortError"
                    ? "O envio demorou mais que o esperado. Tente novamente; seu orçamento continua na tela."
                    : "Não foi possível enviar agora. Seu orçamento continua salvo nesta tela; tente novamente ou fale com a equipe pelo WhatsApp.";
            } finally {
                window.clearTimeout(timeout);
                submitButton.disabled = false;
                submitButton.textContent = "Enviar solicitação";
            }
        }

        function findProduct(index) {
            return state.products.find(product => product.index === Number(index));
        }

        function addProduct(index, amount) {
            const product = findProduct(index);
            if (!product) return null;
            const existing = state.cart.get(product.key);
            const quantity = (existing?.quantity || 0) + amount;
            if (quantity > MAX_QUANTITY) return null;
            state.cart.set(product.key, { product, quantity });
            feedback.textContent = `${product.PRODUTO || "Produto"} adicionado ao orçamento.`;
            renderCart();
            return quantity;
        }

        function setError(error, message = "Não foi possível carregar os produtos agora.") {
            console.error("Não foi possível carregar o simulador de orçamento:", error);
            setStatus(message, "erro");
            const retry = document.createElement("button");
            retry.type = "button";
            retry.className = "orcamento-retry";
            retry.textContent = "Tentar novamente";
            retry.addEventListener("click", loadCatalog, { once: true });
            catalogStatus.append(" ", retry);
            productCount.textContent = "Indisponível";
        }

        async function loadCatalog() {
            setStatus("Carregando produtos e faixas de preço…");
            productCount.textContent = "Carregando…";
            const controller = new AbortController();
            const timeoutId = window.setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
            try {
                const apiUrl = await waitForApiConfig();
                const response = await fetch(apiUrl, { signal: controller.signal });
                if (!response.ok) throw new Error(`Falha ao carregar o catálogo (HTTP ${response.status}).`);
                const data = await response.json();
                if (!Array.isArray(data) || !data.length) throw new Error("O catálogo não retornou produtos.");

                state.products = data.map((product, index) => ({
                    ...product,
                    index,
                    key: String(product.COD_SKU_PAI || `produto-${index}`).trim(),
                    pricing: parsePricing(product, index)
                }));
                buildCategories();
                mixConsultant.renderCategoryOptions();
                renderProducts();
                setStatus("");
            } catch (error) {
                setError(error, error.name === "AbortError"
                    ? "O catálogo demorou mais de 12 segundos. Verifique sua conexão e tente novamente."
                    : "Não foi possível carregar os produtos agora.");
            } finally {
                window.clearTimeout(timeoutId);
            }
        }

        searchInput.addEventListener("input", () => {
            state.search = searchInput.value.trim();
            renderProducts();
        });
        categorySelect.addEventListener("change", () => {
            state.category = categorySelect.value;
            renderProducts();
        });
        productsGrid.addEventListener("click", event => {
            const detailButton = event.target.closest("[data-view-product]");
            if (detailButton) {
                openProductDialog(detailButton.dataset.productIndex);
                return;
            }
            const button = event.target.closest("[data-add-product]");
            if (!button) {
                const card = event.target.closest("[data-product-card]");
                if (card && !event.target.closest("button, input, select, a, label")) {
                    openProductDialog(card.dataset.productIndex);
                }
                return;
            }
            const card = button.closest("[data-product-card]");
            const quantityInput = card?.querySelector("[data-add-quantity]");
            const quantity = quantityInput?.valueAsNumber;
            if (!quantityInput?.validity.valid || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
                quantityInput?.focus();
                if (quantityInput) quantityInput.setAttribute("aria-invalid", "true");
                const addFeedback = card?.querySelector("[data-add-feedback]");
                if (addFeedback) {
                    addFeedback.classList.add("orcamento-add-feedback--erro");
                    addFeedback.textContent = `Digite um número inteiro entre 1 e ${MAX_QUANTITY}.`;
                }
                setStatus("Corrija a quantidade indicada no produto.", "erro");
                return;
            }
            quantityInput.removeAttribute("aria-invalid");
            const newQuantity = addProduct(card.dataset.productIndex, quantity);
            const product = findProduct(card.dataset.productIndex);
            const addFeedback = card.querySelector("[data-add-feedback]");
            if (newQuantity === null) {
                quantityInput.setAttribute("aria-invalid", "true");
                addFeedback?.classList.add("orcamento-add-feedback--erro");
                if (addFeedback) addFeedback.textContent = `O total deste produto passaria de ${MAX_QUANTITY} unidades. O carrinho manteve a quantidade anterior.`;
                setStatus(`Limite de ${MAX_QUANTITY} unidades por produto. Reduza a quantidade para adicionar.`, "erro");
                return;
            }
            setStatus("");
            if (addFeedback && product) {
                addFeedback.classList.remove("orcamento-add-feedback--erro");
                addFeedback.textContent = `${product.PRODUTO || "Produto"} adicionado. ${newQuantity} ${newQuantity === 1 ? "unidade" : "unidades"} no orçamento.`;
            }
            quantityInput.value = "1";
        });
        productsGrid.addEventListener("input", event => {
            if (!event.target.matches("[data-add-quantity]")) return;
            if (!event.target.validity.valid) return;
            event.target.removeAttribute("aria-invalid");
            const card = event.target.closest("[data-product-card]");
            const addFeedback = card?.querySelector("[data-add-feedback]");
            if (addFeedback?.classList.contains("orcamento-add-feedback--erro")) {
                addFeedback.classList.remove("orcamento-add-feedback--erro");
                addFeedback.textContent = "";
                setStatus("");
            }
        });
        cartItemsElement.addEventListener("change", event => {
            if (!event.target.matches("[data-cart-quantity]")) return;
            const card = event.target.closest("[data-cart-item]");
            const product = findProduct(card?.dataset.productIndex);
            const quantity = event.target.valueAsNumber;
            if (!product) return;
            const previousQuantity = state.cart.get(product.key)?.quantity || 1;
            if (!event.target.validity.valid || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
                event.target.value = String(previousQuantity);
                event.target.removeAttribute("aria-invalid");
                feedback.textContent = `A quantidade de ${product.PRODUTO || "produto"} precisa ser um número inteiro entre 1 e ${MAX_QUANTITY}. O valor anterior foi mantido.`;
                return;
            }
            state.cart.set(product.key, { product, quantity });
            renderCart();
            const updatedInput = cartItemsElement.querySelector(`[data-cart-item][data-product-index="${product.index}"] [data-cart-quantity]`);
            updatedInput?.focus({ preventScroll: true });
        });
        cartItemsElement.addEventListener("click", event => {
            const adjustButton = event.target.closest("[data-adjust-cart]");
            if (adjustButton) {
                const card = adjustButton.closest("[data-cart-item]");
                const product = findProduct(card?.dataset.productIndex);
                const currentQuantity = product ? state.cart.get(product.key)?.quantity : 0;
                const nextQuantity = currentQuantity + (adjustButton.dataset.adjustCart === "mais" ? 1 : -1);
                if (!product || nextQuantity < 1 || nextQuantity > MAX_QUANTITY) return;

                state.cart.set(product.key, { product, quantity: nextQuantity });
                renderCart();
                feedback.textContent = "Quantidade de " + (product.PRODUTO || "produto") + " atualizada.";
                const updatedCard = cartItemsElement.querySelector("[data-cart-item][data-product-index=\"" + product.index + "\"]");
                const nextFocus = adjustButton.dataset.adjustCart === "menos" && nextQuantity === 1
                    ? updatedCard?.querySelector("[data-cart-quantity]")
                    : updatedCard?.querySelector("[data-adjust-cart=\"" + adjustButton.dataset.adjustCart + "\"]");
                nextFocus?.focus({ preventScroll: true });
                return;
            }

            const button = event.target.closest("[data-remove-product]");
            if (!button) return;
            const card = button.closest("[data-cart-item]");
            const product = findProduct(card?.dataset.productIndex);
            if (product) state.cart.delete(product.key);
            feedback.textContent = (product?.PRODUTO || "Produto") + " removido do orçamento.";
            renderCart();
        });
        tierProgressElement.addEventListener("click", event => {
            const button = event.target.closest("[data-tier-add]");
            if (!button) return;
            const productIndex = Number(button.dataset.productIndex);
            const quantity = Number(button.dataset.addQuantity);
            const product = findProduct(productIndex);
            if (!product || !Number.isInteger(quantity) || quantity < 1) return;
            const addedQuantity = addProduct(productIndex, quantity);
            if (addedQuantity === null) {
                feedback.textContent = "Não foi possível adicionar essa quantidade. Ajuste o orçamento manualmente.";
                return;
            }
            feedback.textContent = quantity + " " + (quantity === 1 ? "unidade" : "unidades") +
                " de " + (product.PRODUTO || "produto") + " adicionadas. Preços e totais atualizados.";
            const updatedInput = cartItemsElement.querySelector('[data-cart-item][data-product-index="' + productIndex + '"] [data-cart-quantity]');
            updatedInput?.focus({ preventScroll: true });
        });
        productDialogContent.addEventListener("click", event => {
            if (event.target.closest("[data-dialog-close]")) {
                if (typeof productDialog.close === "function") productDialog.close();
                else productDialog.removeAttribute("open");
                return;
            }
            const detailButton = event.target.closest("[data-view-product]");
            if (detailButton) {
                openProductDialog(detailButton.dataset.productIndex);
                return;
            }
            const addButton = event.target.closest("[data-dialog-add-product]");
            if (!addButton) return;
            const addedQuantity = addProduct(addButton.dataset.productIndex, 1);
            const dialogFeedback = productDialogContent.querySelector("[data-dialog-feedback]");
            const product = findProduct(addButton.dataset.productIndex);
            if (dialogFeedback) {
                dialogFeedback.textContent = addedQuantity === null
                    ? "O limite deste produto foi atingido. Reduza a quantidade no orçamento para adicionar mais."
                    : (product?.PRODUTO || "Produto") + " adicionado. Ajuste a quantidade no orçamento quando quiser.";
            }
        });
        productDialog.addEventListener("click", event => {
            if (event.target !== productDialog) return;
            if (typeof productDialog.close === "function") productDialog.close();
            else productDialog.removeAttribute("open");
        });
        root.querySelectorAll('input[name="orcamento-entrega"]').forEach(input => {
            input.addEventListener("change", () => {
                if (!input.checked) return;
                state.shippingMethod = input.value;
                renderCart();
            });
        });
        copyButton.addEventListener("click", copyQuote);
        printButton.addEventListener("click", () => window.print());
        if (requestButton && requestDialog && requestForm && requestStatus && requestSummary &&
            requestTitle && requestFields && requestNotice && requestSuccess && requestSuccessDetail &&
            requestSubmitButton && requestReturnButton) {
            requestButton.addEventListener("click", () => {
                resetRequestSuccess();
                const calculation = state.pricing || getCartCalculation();
                activeSubmissionId = createSubmissionId();
                const units = calculation.lines.reduce((sum, line) => sum + line.quantity, 0);
                const amount = calculation.boletoTotalCents === null ? "" : ` · estimativa no boleto ${formatCurrency(calculation.boletoTotalCents / 100)}`;
                requestSummary.textContent = `${calculation.lines.length} ${calculation.lines.length === 1 ? "produto" : "produtos"}, ${units} ${units === 1 ? "unidade" : "unidades"}${amount}. A equipe confirmará os valores antes do pedido.`;
                requestStatus.textContent = "";
                requestStatus.hidden = false;
                requestStatus.className = "orcamento-pedido-status";
                if (typeof requestDialog.showModal === "function") requestDialog.showModal();
                else requestDialog.setAttribute("open", "");
                requestForm.elements.name.focus();
            });
            requestForm.addEventListener("change", event => {
                if (event.target.matches('input[name="channel"]')) updateRequestChannel();
            });
            requestForm.addEventListener("submit", submitQuoteRequest);
            requestDialog.querySelectorAll("[data-request-close]").forEach(button => button.addEventListener("click", () => {
                if (typeof requestDialog.close === "function") requestDialog.close();
                else requestDialog.removeAttribute("open");
            }));
            requestDialog.addEventListener("click", event => {
                if (event.target !== requestDialog) return;
                if (typeof requestDialog.close === "function") requestDialog.close();
                else requestDialog.removeAttribute("open");
            });
            updateRequestChannel();
        }
        viewQuoteButton.addEventListener("click", () => {
            quoteSummary.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
            quoteSummary.focus({ preventScroll: true });
        });
        mobileSummaryResizeObserver?.observe(mobileSummary);
        window.addEventListener("resize", updateMobileSummarySpace, { passive: true });

        renderPolicy();
        renderCart();
        loadCatalog();
    }

    function start() {
        initialize(document.querySelector("[data-orcamento-root]"));
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
        start();
    }
})();
