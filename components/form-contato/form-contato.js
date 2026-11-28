// Formulário de contato: todo envio vai para o Tally (BEaMRA) e o Tally entrega no CRM do ERP.
// Não existe mais Google Apps Script aqui.
(function () {
    var TALLY_ID = "BEaMRA";
    var iframe = document.getElementById("tally-contato");
    if (!iframe) return;

    // O Tally repassa sozinho as UTMs/gclid da página para os campos ocultos do formulário
    var qs = window.location.search.replace(/^\?/, "");
    var embed = "https://tally.so/embed/" + TALLY_ID + "?alignLeft=1&hideTitle=1&transparentBackground=1&dynamicHeight=1";
    iframe.setAttribute("data-tally-src", embed);

    var link = document.getElementById("tally-contato-link");
    if (link) link.href = "https://tally.so/r/" + TALLY_ID + (qs ? "?" + qs : "");

    function carregar() {
        if (window.Tally) { window.Tally.loadEmbeds(); return; }
        iframe.src = embed + (qs ? "&" + qs : "");
    }
    if (window.Tally) {
        carregar();
    } else {
        var existente = document.querySelector('script[src="https://tally.so/widgets/embed.js"]');
        if (existente) {
            existente.addEventListener("load", carregar);
            existente.addEventListener("error", carregar);
        } else {
            var ts = document.createElement("script");
            ts.src = "https://tally.so/widgets/embed.js";
            ts.onload = carregar;
            ts.onerror = carregar;
            document.body.appendChild(ts);
        }
    }

    // Conversões (GA4 + Google Ads) quando o lojista envia o formulário
    var convertido = false;
    window.addEventListener("message", function (e) {
        if (typeof e.origin !== "string" || e.origin.indexOf("tally.so") === -1) return;
        var data = e.data;
        if (typeof data === "string") { try { data = JSON.parse(data); } catch (err) { return; } }
        if (!data || data.event !== "Tally.FormSubmitted" || convertido) return;
        convertido = true;
        if (typeof window.gtag === "function") {
            window.gtag("event", "generate_lead", { send_to: "G-2SYWRJ78N6", form_id: "lojista_contact", form_name: "Contato para lojistas", page_path: window.location.pathname });
            window.gtag("event", "conversion", { send_to: "AW-17697272500/ZMjECLiboLIdELTl2_ZB" });
        }
    });
})();
