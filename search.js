(function () {
  /* ── LABELS / ROUTING ── */
  var TYPE_LABELS = {
    'bangles-bracelets':'Bangles / Bracelets','rings':'Rings','earrings':'Earrings',
    'pendants':'Pendants','pendant-sets':'Pendant Sets','necklace-sets':'Necklace Sets',
    'mangalsutra':'Mangalsutra','brooches':'Brooches','anklets':'Anklets',
    'wristlets':'Wristlets','chain':'Chain','necklaces':'Necklaces'
  };
  var GROUP_PAGE  = { forher:'/forher', forhim:'/forhim', virasat:'/virasat' };
  var GROUP_LABEL = { forher:'For Her', forhim:'For Him', virasat:'Virasat' };

  /* ── CACHE CONFIG ── */
  var CACHE_KEY = 'hoa_search_products_v1';
  var CACHE_TTL_MS = 10 * 60 * 1000;

  /* ── DEFAULT CATEGORY SUGGESTIONS (shown before typing) ── */
  var DEFAULTS = [
    { label:'Rings',        slug:'rings',             page:'/forher' },
    { label:'Earrings',     slug:'earrings',          page:'/forher' },
    { label:'Bangles',      slug:'bangles-bracelets', page:'/forher' },
    { label:'Pendants',     slug:'pendants',          page:'/forher' },
    { label:'Necklaces',    slug:'necklaces',         page:'/forher' },
    { label:'Mangalsutra',  slug:'mangalsutra',       page:'/forher' },
    { label:'Anklets',      slug:'anklets',           page:'/forher' },
    { label:'For Him',      slug:'',                  page:'/forhim' },
    { label:'Virasat',      slug:'',                  page:'/virasat' }
  ];

  /* ── TYPO CORRECTIONS ── */
  var TYPOS = {
    'earings':'earrings','earing':'earring','earring':'earrings',
    'bangels':'bangles','bangel':'bangle','braclet':'bracelet','braclets':'bracelets',
    'neclace':'necklace','necklase':'necklace','neckless':'necklace',
    'pendent':'pendant','pendents':'pendants','pendunt':'pendant',
    'mangalsutar':'mangalsutra','manglasutra':'mangalsutra','managalsutra':'mangalsutra',
    'brooch':'brooches','broche':'brooches','broches':'brooches',
    'anklet':'anklets','wristlet':'wristlets',
    'jewellry':'jewellery','jewlery':'jewellery','jewlry':'jewellery',
    'silver':'silver','silvar':'silver','sliver':'silver',
    'rigns':'rings','rigng':'ring','rins':'rings'
  };

  /* ── COLOR SYNONYMS (metadata/text-based — avoids downloading product images for canvas extraction) ── */
  var COLORS = {
    red:    ['red','ruby','crimson','garnet','coral','cherry'],
    pink:   ['pink','rose','blush','coral','peach','magenta','rosy'],
    blue:   ['blue','sapphire','navy','aqua','teal','cobalt','indigo','azure'],
    green:  ['green','emerald','jade','olive','mint','turquoise','forest'],
    yellow: ['yellow','gold','amber','citrine','topaz','sunny','lemon'],
    gold:   ['gold','golden','amber','yellow','topaz','bronze','warm'],
    white:  ['white','pearl','ivory','cream','moonstone','milky','clear'],
    black:  ['black','onyx','dark','jet','ebony','obsidian','noir'],
    purple: ['purple','amethyst','lavender','violet','mauve','lilac','plum'],
    orange: ['orange','coral','carnelian','amber','sunset','rust','copper'],
    brown:  ['brown','chocolate','coffee','bronze','walnut','rustic'],
    grey:   ['grey','gray','silver','platinum','slate','ash'],
    gray:   ['grey','gray','silver','platinum','slate','ash'],
    silver: ['silver','platinum','grey','gray','chrome','metallic','steel']
  };

  /* ── CACHE HELPERS ── */
  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.v) || Date.now() - parsed.t > CACHE_TTL_MS) {
        localStorage.removeItem(CACHE_KEY);
        return null;
      }
      return parsed.v;
    } catch (e) { return null; }
  }
  function writeCache(list) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), v: list })); } catch (e) {}
  }

  /* ── FIREBASE / PRODUCT LOADING (lazy, cached, single-flight) ── */
  var firebaseConfig = {
    apiKey:"AIzaSyBwqpavjzi15Zt9qHoufjJFI05k7AAHLRs",
    authDomain:"house-of-ansh.firebaseapp.com",
    projectId:"house-of-ansh",
    storageBucket:"house-of-ansh.firebasestorage.app",
    messagingSenderId:"386185011014",
    appId:"1:386185011014:web:fef798d4e17c84170bcf47"
  };
  var productsPromise = null;
  var productsError = false;
  var fuseInstance = null;
  var fuseSourceList = null;

  function loadProducts() {
    var cached = readCache();
    if (cached) {
      productsError = false;
      return Promise.resolve(cached);
    }
    if (productsPromise) return productsPromise;
    productsError = false;
    productsPromise = Promise.all([
      import("https://www.gstatic.com/firebasejs/11.0.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js")
    ]).then(function(mods){
      var app = mods[0].getApps().length ? mods[0].getApps()[0] : mods[0].initializeApp(firebaseConfig);
      var db  = mods[1].getFirestore(app);
      return mods[1].getDocs(mods[1].collection(db,'products'));
    }).then(function(snap){
      var list = snap.docs.map(function(d){
        var p = d.data();
        var typeSlugs = (Array.isArray(p.productTypes)&&p.productTypes.length)?p.productTypes:(p.productType?[p.productType]:[]);
        var typeLabel = typeSlugs.map(function(s){return TYPE_LABELS[s]||s;}).filter(Boolean).join(' · ');
        var thumb = (Array.isArray(p.images)&&p.images[0])||p.imageUrl||'';
        var cats  = Array.isArray(p.categories)?p.categories:(p.category?[p.category]:[]);
        var gk    = cats.indexOf('virasat')!==-1?'virasat':(cats.indexOf('forhim')!==-1?'forhim':'forher');
        var colorMeta = Array.isArray(p.colors) ? p.colors.join(' ') : (p.color || '');
        // Store only the minimal fields required for search & result rendering
        return {
          id:d.id, name:p.name||'', price:Number(p.price)||0,
          img:thumb, cat:typeSlugs.join(' '), typeLabel:typeLabel,
          group:GROUP_LABEL[gk], page:GROUP_PAGE[gk],
          description:(p.description||'').slice(0,220),
          colors:colorMeta,
          availability:p.availability||'in-stock'
        };
      });
      writeCache(list);
      return list;
    }).catch(function(){
      productsError = true;
      productsPromise = null;
      return [];
    });
    return productsPromise;
  }

  /* ── LOAD FUSE.JS (fuzzy search, single-flight) ── */
  var fusePromise = null;
  function loadFuse() {
    if (window.Fuse) return Promise.resolve(true);
    if (fusePromise) return fusePromise;
    fusePromise = new Promise(function(resolve){
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/fuse.js/7.0.0/fuse.min.js';
      s.async = true;
      s.onload = function(){ resolve(true); };
      s.onerror = function(){ fusePromise = null; resolve(false); };
      document.head.appendChild(s);
    });
    return fusePromise;
  }

  function getFuse(list) {
    if (!window.Fuse) return null;
    if (!fuseInstance || fuseSourceList !== list) {
      fuseSourceList = list;
      fuseInstance = new Fuse(list, {
        keys:[
          { name:'name', weight:0.55 },
          { name:'typeLabel', weight:0.2 },
          { name:'group', weight:0.1 },
          { name:'colors', weight:0.1 },
          { name:'description', weight:0.05 }
        ],
        threshold:0.42,
        includeScore:true,
        ignoreLocation:true,
        minMatchCharLength:2
      });
    }
    return fuseInstance;
  }

  /* ── RECENT SEARCHES ── */
  function getRecent(){try{return JSON.parse(localStorage.getItem('hoa_recent_searches')||'[]');}catch(e){return[];}}
  function addRecent(q){
    if(!q||q.length<2)return;
    var r=getRecent().filter(function(x){return x.toLowerCase()!==q.toLowerCase();});
    r.unshift(q); r=r.slice(0,5);
    try{localStorage.setItem('hoa_recent_searches',JSON.stringify(r));}catch(e){}
  }

  /* ── HELPERS ── */
  function he(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

  function correctTypos(q) {
    return q.split(/\s+/).map(function(w){
      var lw=w.toLowerCase(); return TYPOS[lw]||w;
    }).join(' ');
  }

  function extractColorQuery(q) {
    var words=q.toLowerCase().split(/\s+/);
    for(var i=0;i<words.length;i++){
      if(COLORS[words[i]]) return {word:words[i],synonyms:COLORS[words[i]]};
    }
    return null;
  }

  function productUrl(p){
    var safeImg = (p.img && p.img.length <= 500) ? encodeURIComponent(p.img) : '';
    return '/product?id='+encodeURIComponent(p.id)+'&name='+encodeURIComponent(p.name)+
      '&cat='+encodeURIComponent(p.cat)+'&price='+encodeURIComponent(p.price)+
      '&avail='+encodeURIComponent(p.availability)+'&img='+safeImg+
      '&from='+encodeURIComponent(p.page);
  }

  function resultHtml(p, i, total) {
    var border=i<total-1?'border-bottom:1px solid var(--hoa-cream-border,#E4D2CB);':'';
    var thumb=p.img
      ?'<img src="'+he(p.img)+'" width="46" height="46" loading="lazy" decoding="async" style="width:46px;height:46px;object-fit:cover;margin-right:14px;flex-shrink:0;" alt=""/>'
      :'<div style="width:46px;height:46px;background:var(--hoa-cream-warm,#F0E3DA);margin-right:14px;flex-shrink:0;"></div>';
    return '<a href="'+productUrl(p)+'" onclick="closeSearch();if(typeof addRecentSearch===\'function\')addRecentSearch()" '+
      'style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;text-decoration:none;'+border+
      'transition:background .15s;" onmouseover="this.style.background=\'#EBD2CE\'" '+
      'onmouseout="this.style.background=\'\'">' +
      '<div style="display:flex;align-items:center;min-width:0;">'+thumb+
      '<div style="min-width:0;">'+
      '<div style="font-family:var(--font-heading,\'Outfit\',sans-serif);font-size:14px;font-weight:500;color:var(--hoa-burgundy-deep,#380F18);margin-bottom:3px;'+
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+he(p.name)+'</div>'+
      '<div style="font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:var(--hoa-rose-text,#91505D);">'+
      he(p.group)+(p.typeLabel?' · '+he(p.typeLabel):'')+'</div>'+
      '</div></div>'+
      '<span style="font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:15px;font-weight:500;color:var(--hoa-burgundy,#5A1826);flex-shrink:0;margin-left:20px;">'+
      '₹'+p.price.toLocaleString('en-IN')+'</span></a>';
  }

  /* ── SEARCH LOGIC ── */
  function doSearch(rawQ, list, box, hint) {
    var q = correctTypos(rawQ.trim());
    var colorInfo = extractColorQuery(q);
    var textQ = colorInfo ? q.replace(new RegExp('\\b'+colorInfo.word+'\\b','i'),'').trim() : q;

    var matches = [];
    var fuse = getFuse(list);

    if(fuse && textQ.length >= 2) {
      matches = fuse.search(textQ).map(function(r){return r.item;});
    } else if(textQ.length >= 2) {
      var lq = textQ.toLowerCase();
      matches = list.filter(function(p){
        return p.name.toLowerCase().indexOf(lq)!==-1 ||
               p.typeLabel.toLowerCase().indexOf(lq)!==-1 ||
               p.group.toLowerCase().indexOf(lq)!==-1 ||
               (p.colors && p.colors.toLowerCase().indexOf(lq)!==-1);
      });
    } else {
      matches = list.slice();
    }

    // Apply color filter using text/metadata synonyms (no runtime image downloads)
    if(colorInfo) {
      var syns = colorInfo.synonyms;
      var colorMatches = matches.filter(function(p){
        var txt=(p.name+' '+p.typeLabel+' '+p.description+' '+(p.colors||'')).toLowerCase();
        return syns.some(function(s){return txt.indexOf(s)!==-1;});
      });

      var seen={};
      var merged=[];
      colorMatches.forEach(function(p){if(!seen[p.id]){seen[p.id]=1;merged.push(p);}});
      if(merged.length > 0) {
        matches = merged;
      } else {
        matches = list.filter(function(p){
          var txt=(p.name+' '+p.typeLabel+' '+p.description+' '+(p.colors||'')).toLowerCase();
          return syns.some(function(s){return txt.indexOf(s)!==-1;});
        });
      }
    }

    if(hint) hint.style.display='none';
    if(productsError && !list.length) {
      box.innerHTML='<p style="font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:11px;letter-spacing:1.5px;'+
        'text-transform:uppercase;color:var(--hoa-ink-muted,#87545C);text-align:center;padding:28px 20px;">'+
        'Unable to load search right now. Please try again.</p>';
      box.style.display='block';
      return;
    }
    if(!matches.length) {
      box.innerHTML='<p style="font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:11px;letter-spacing:1.5px;'+
        'text-transform:uppercase;color:var(--hoa-ink-muted,#87545C);text-align:center;padding:28px 20px;">'+
        'No pieces found for &ldquo;'+he(rawQ)+'&rdquo;</p>';
      box.style.display='block';
      return;
    }

    var shown = matches.slice(0, 8);
    var html = shown.map(function(p,i){return resultHtml(p,i,shown.length);}).join('');
    if(matches.length > 8) {
      html += '<div style="text-align:center;padding:12px;font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:10px;'+
        'letter-spacing:1.5px;text-transform:uppercase;color:var(--hoa-burgundy,#5A1826);border-top:1px solid var(--hoa-cream-border,#E4D2CB);">'+
        '+ '+(matches.length-8)+' more &mdash; press Enter to browse</div>';
    }
    box.innerHTML = html;
    box.style.display='block';
  }

  /* ── DEFAULT / RECENT SUGGESTIONS VIEW ── */
  function renderDefaults(box, hint) {
    var recent = getRecent();
    var html = '';
    if(recent.length) {
      html += '<div style="padding:12px 20px 6px;font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:10px;letter-spacing:1.8px;'+
        'text-transform:uppercase;color:var(--hoa-ink-muted,#87545C);">Recent Searches</div>';
      html += '<div style="display:flex;flex-wrap:wrap;gap:6px;padding:4px 20px 14px;">';
      recent.forEach(function(r){
        html += '<button onclick="var i=document.getElementById(\'search-input\');i.value=\''+
          he(r).replace(/'/g,"\\'")+'\';i.dispatchEvent(new Event(\'input\'));" '+
          'style="background:none;border:1px solid var(--hoa-pink-hairline,#E2BFBF);color:var(--hoa-burgundy,#5A1826);font-family:var(--font-body,\'DM Sans\',sans-serif);'+
          'font-size:10px;letter-spacing:1.2px;text-transform:uppercase;padding:5px 12px;cursor:pointer;'+
          'transition:color .2s,border-color .2s;" '+
          'onmouseover="this.style.color=\'#380F18\';this.style.borderColor=\'#5A1826\';" '+
          'onmouseout="this.style.color=\'#5A1826\';this.style.borderColor=\'#E2BFBF\';">'+he(r)+'</button>';
      });
      html += '</div><div style="height:1px;background:var(--hoa-cream-border,#E4D2CB);margin:0 20px;"></div>';
    }
    html += '<div style="padding:12px 20px 6px;font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:10px;letter-spacing:1.8px;'+
      'text-transform:uppercase;color:var(--hoa-ink-muted,#87545C);">Browse by Category</div>';
    html += '<div style="display:flex;flex-wrap:wrap;gap:6px;padding:4px 20px 16px;">';
    DEFAULTS.forEach(function(d){
      var href = d.slug ? d.page+'#'+d.slug : d.page;
      html += '<a href="'+href+'" onclick="closeSearch()" '+
        'style="border:1px solid var(--hoa-pink-hairline,#E2BFBF);color:var(--hoa-burgundy,#5A1826);font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:10px;'+
        'letter-spacing:1.2px;text-transform:uppercase;padding:6px 13px;text-decoration:none;'+
        'transition:color .2s,border-color .2s;" '+
        'onmouseover="this.style.color=\'#380F18\';this.style.borderColor=\'#5A1826\';" '+
        'onmouseout="this.style.color=\'#5A1826\';this.style.borderColor=\'#E2BFBF\';">'+he(d.label)+'</a>';
    });
    html += '</div>';
    if(hint) hint.style.display='none';
    box.innerHTML = html;
    box.style.display='block';
  }

  /* ── INIT ── */
  function init() {
    var overlay = document.getElementById('search-overlay');
    var input   = document.getElementById('search-input');
    if(!overlay||!input) return;

    var hint = overlay.querySelector('p');
    var box  = document.createElement('div');
    box.id = 'hoa-sr';
    box.style.cssText = 'width:560px;max-width:90vw;margin-top:20px;background:var(--hoa-cream-pure,#FDF9F5);'+
      'border:1px solid var(--hoa-cream-border,#E4D2CB);display:none;max-height:60vh;overflow-y:auto;';
    if(hint) hint.insertAdjacentElement('afterend', box);
    else overlay.appendChild(box);

    var prefetched = false;
    function prefetch() {
      if(prefetched) return; prefetched=true;
      loadFuse();
      loadProducts();
    }

    window.addRecentSearch = function(){};

    var currentQ = '';
    var debounceTimer = null;
    input.addEventListener('input', function(){
      var q = this.value.trim();
      currentQ = q;
      if(debounceTimer) clearTimeout(debounceTimer);
      if(!q) {
        renderDefaults(box, hint);
        return;
      }
      if(q.length < 2){ box.style.display='none'; if(hint)hint.style.display=''; return; }

      if(hint) hint.style.display='none';
      box.innerHTML='<p style="font-family:var(--font-body,\'DM Sans\',sans-serif);font-size:11px;letter-spacing:1.8px;'+
        'text-transform:uppercase;color:var(--hoa-ink-muted,#87545C);text-align:center;padding:24px;">Searching&hellip;</p>';
      box.style.display='block';

      debounceTimer = setTimeout(function(){
        Promise.all([loadProducts(), loadFuse()]).then(function(results){
          if(input.value.trim()!==q) return;
          addRecent(q);
          doSearch(q, results[0], box, hint);
        });
      }, 120);
    });

    input.addEventListener('focus', function(){
      prefetch();
      if(!this.value.trim()) renderDefaults(box, hint);
    });

    input.addEventListener('keydown', function(e){
      if(e.key==='Enter'){
        var first=box.querySelector('a');
        if(first){addRecent(currentQ);first.click();}
      }
    });

    var _orig = window.closeSearch;
    window.closeSearch = function(){
      if(debounceTimer) clearTimeout(debounceTimer);
      if(_orig) _orig();
      input.value=''; currentQ='';
      box.style.display='none'; box.innerHTML='';
      if(hint) hint.style.display='';
    };
  }


  /* ── HOVER / TOUCH PREFETCH (instant navigation between pages) ── */
  var _prefetchedUrls = {};
  function prefetchLink(e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#' || /^https?:/i.test(href) || /^mailto:/i.test(href) || /^tel:/i.test(href)) return;
    var clean = href.split('#')[0].split('?')[0];
    if (!clean || !/^(?:\/[a-z0-9\/-]+|[a-z0-9-]+\.html)$/i.test(clean) || _prefetchedUrls[clean]) return;
    _prefetchedUrls[clean] = 1;
    var l = document.createElement('link');
    l.rel = 'prefetch';
    l.href = clean;
    document.head.appendChild(l);
  }
  document.addEventListener('pointerenter', prefetchLink, { capture: true, passive: true });
  document.addEventListener('touchstart', prefetchLink, { capture: true, passive: true });

  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',init);
  } else {
    init();
  }
})();
