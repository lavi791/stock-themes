/* 🎓 Lessons (#/learn, #/learn/<id>): ten short beginner lessons with live examples from the site's data,
   a 3-question quiz each, progress checkmarks in localStorage (st.lessons.v1), and an
   "Ask the Value Coach about this" button. Educational only, not advice. */
(function () {
  'use strict';
  const ST = window.ST;
  if (!ST || !ST.views) return;
  const { esc, isNum } = ST;
  const K = 'st.lessons.v1';

  // ---------- live examples (each falls back to plain text when a ticker is missing) ----------
  const S = (tk) => ST.stock(tk);
  const px = (s) => ST.fmtPrice(s.price, s.currency);
  const cap = (s) => ST.fmtCap(s.market_cap, s.currency);
  const pct = (v, d = 1) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%' : '—');
  const link = (s) => `<a href="#/stock/${encodeURIComponent(s.ticker)}" class="tk-link">${esc(s.ticker)}</a>`;
  const asOf = () => { const d = ST.data(); return d ? ST.fmtDate(d.updated_at) : ''; };
  const sp500 = () => Object.values(ST.data().stocks).filter((s) => s.sp500 && isNum(s.price));
  const example = (html) => `<div class="lesson-ex"><div class="ex-h">📊 Real example from the site <span class="muted">(data as of ${esc(asOf())})</span></div>${html}</div>`;

  const LESSONS = [
    {
      id: 'stock', icon: '🧩', title: 'What is a stock?',
      body: () => {
        const a = S('AAPL') && isNum(S('AAPL').market_cap) ? S('AAPL') : null;
        return `<p>A <b>stock</b> (also called a <b>share</b>) is a small piece of ownership in a company. When a company wants money to grow, it can split itself into millions of pieces and sell them to the public on a <b>stock exchange</b>, like the New York Stock Exchange, the Nasdaq or the Tel Aviv Stock Exchange.</p>
        <p>If you own a share, you own a tiny slice of the business: its factories, its brands, and its future profits. You don’t run the company, but you usually get a vote at the yearly shareholder meeting, and some companies share part of their profits with you as <b>dividends</b>.</p>
        <p>The price of a share moves every trading day. It goes up when more people want to buy than sell, often because they expect the company to earn more in the future. It goes down when people expect less. In the short run prices can jump around for almost any reason; over many years they tend to follow how much money the business actually makes.</p>
        <p>Each stock has a short code called a <b>ticker</b>: Apple is AAPL, Nike is NKE. Stocks traded in Tel Aviv end in <b>.TA</b> on this site, like TEVA.TA.</p>
        ${a ? example(`<p>One share of Apple (${link(a)}) last closed at <b>${px(a)}</b>. Apple has about <b>${(a.market_cap / a.price / 1e9).toFixed(1)} billion</b> shares, so buying one makes you the owner of one of those billions of slices. The whole company (its market cap) is worth about <b>${cap(a)}</b>.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What do you own when you buy a share of a company?', a: ['A loan you gave the company', 'A small piece of the company', 'A coupon for its products', 'A job at the company'], c: 1, why: 'A share is part ownership. A loan to a company is a bond, not a stock.' },
        { q: 'What is a ticker?', a: ['The company’s CEO', 'A short code for a stock, like NKE', 'The daily price change', 'A type of dividend'], c: 1, why: 'A ticker is the short symbol used to look a stock up, like AAPL for Apple.' },
        { q: 'Over many years, what do stock prices tend to follow?', a: ['The weather', 'How much money the business makes', 'The number of employees', 'Nothing at all'], c: 1, why: 'Short-term moves can be random, but long-term prices tend to track the company’s earnings.' },
      ],
    },
    {
      id: 'etf', icon: '🧺', title: 'Stock vs ETF',
      body: () => {
        const spy = S('SPY'), voo = S('VOO'), nv = S('NVDA'), f = voo || spy;
        return `<p>When you buy a <b>stock</b>, you own one company. When you buy an <b>ETF</b> (exchange-traded fund), you buy a basket that holds many stocks, or bonds, or gold, all in one share. ETFs trade on the exchange just like stocks, so you can buy and sell them during the day.</p>
        <p>Many popular ETFs are <b>index funds</b>: they simply copy a list, such as the S&amp;P 500 (the 500 big US companies). If one company in the basket has a bad year, it’s only a small part of the whole, so the ride is usually smoother than holding a single stock.</p>
        <p>The trade-off is that you also own the losers, and you can’t beat the market with an index fund: you <i>are</i> the market. ETFs also charge a small yearly fee called the <b>expense ratio</b> (see the fees lesson).</p>
        <p>A simple way to think about it: a stock is one player, an ETF is the whole team. Picking one great player can pay off big, but the team is less likely to lose everything.</p>
        ${f && nv ? example(`<p>${link(f)} holds about 500 companies and charges ${isNum(f.expense_ratio) ? f.expense_ratio.toFixed(2) + '%' : 'a tiny fee'} a year. Over the last year it moved <b>${pct(f.return_1y)}</b>. A single stock like ${link(nv)} moved <b>${pct(nv.return_1y)}</b>: single stocks can do much better, or much worse, than the basket.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What is an ETF?', a: ['A single company', 'A basket of many investments you buy in one share', 'A bank account', 'A type of tax'], c: 1, why: 'An ETF bundles many stocks (or bonds, or gold) into one fund you can trade like a stock.' },
        { q: 'Why is an S&P 500 ETF usually less bumpy than one stock?', a: ['It’s guaranteed by the government', 'Its price never changes', 'One bad company is only a small part of the basket', 'It only holds winners'], c: 2, why: 'Spreading money over 500 companies means one company’s bad news barely moves the total.' },
        { q: 'What is the yearly fee of an ETF called?', a: ['Dividend', 'Expense ratio', 'Market cap', 'P/E ratio'], c: 1, why: 'The expense ratio is the percentage of your money the fund charges each year.' },
      ],
    },
    {
      id: 'marketcap', icon: '📏', title: 'Price & market cap',
      body: () => {
        const list = sp500().filter((s) => isNum(s.market_cap));
        const hi = list.slice().sort((a, b) => b.price - a.price)[0];
        const big = hi && list.filter((s) => s.price < hi.price / 10 && s.market_cap > hi.market_cap * 3).sort((a, b) => b.market_cap - a.market_cap)[0];
        return `<p>A share’s <b>price</b> alone tells you very little about how big or how “expensive” a company is. What matters is the price <i>times</i> the number of shares. That total is the <b>market capitalization</b>, or <b>market cap</b>:</p>
        <p class="formula">Market cap = share price × number of shares</p>
        <p>A $1,000 share is not “more expensive” than a $50 share. If the $1,000 company has only 10 million shares, it’s worth $10 billion. If the $50 company has 2 billion shares, it’s worth $100 billion: ten times bigger.</p>
        <p>People group companies by size: <b>large caps</b> (over about $10 billion), <b>mid caps</b> ($2–10 billion) and <b>small caps</b> (under $2 billion). Bigger companies tend to be steadier; smaller ones can grow faster but are often riskier.</p>
        <p>Also remember that a low price doesn’t mean a stock is “cheap” or about to go up. To judge whether a price is high or low, investors compare it with the company’s profits, which is what the P/E ratio does.</p>
        ${hi && big ? example(`<p>${link(hi)} has one of the highest share prices in the S&amp;P 500 at <b>${px(hi)}</b>, with a market cap of <b>${cap(hi)}</b>. ${link(big)} costs only <b>${px(big)}</b> a share, yet the whole company is worth <b>${cap(big)}</b>, much bigger.</p>`) : ''}`;
      },
      quiz: [
        { q: 'How is market cap calculated?', a: ['Price × number of shares', 'Price ÷ earnings', 'Profit × employees', 'Dividends × years'], c: 0, why: 'Market cap is the share price multiplied by all the shares that exist.' },
        { q: 'Stock A costs $500 a share, stock B costs $20. Which company is bigger?', a: ['A, because its price is higher', 'B, because its price is lower', 'You can’t tell without the number of shares', 'They are the same size'], c: 2, why: 'Size depends on price × shares, so the price alone can’t tell you.' },
        { q: 'Roughly what is a “large cap” company?', a: ['Worth over about $10 billion', 'Worth under $1 million', 'Any company with a high share price', 'A company with many employees'], c: 0, why: 'Large caps are usually companies worth more than about $10 billion.' },
      ],
    },
    {
      id: 'pe', icon: '🧮', title: 'The P/E ratio',
      body: () => {
        const k = S('KO');
        const eps = k && isNum(k.pe) && k.pe > 0 ? k.price / k.pe : null;
        const pes = sp500().map((s) => s.pe).filter((v) => isNum(v) && v > 0).sort((a, b) => a - b);
        const med = pes.length ? pes[Math.floor(pes.length / 2)] : null;
        return `<p>The <b>price-to-earnings ratio</b> (P/E) compares a share’s price with the profit the company made per share over the last year (its <b>earnings per share</b>, or EPS):</p>
        <p class="formula">P/E = share price ÷ earnings per share</p>
        <p>You can read it as: “How many dollars am I paying for each $1 of yearly profit?” A P/E of 20 means you pay $20 for every $1 the company earned last year.</p>
        <p>A <b>low P/E</b> can mean a bargain, or it can mean investors expect profits to shrink. A <b>high P/E</b> can mean the stock is pricey, or that investors expect fast growth. So P/E is a starting point for questions, not an answer. It’s most useful when you compare similar companies, for example two banks, rather than a bank with a software company.</p>
        <p>If a company lost money, there’s no meaningful P/E, which is why you’ll sometimes see a dash on this site. “Forward P/E” uses next year’s <i>expected</i> profit instead of last year’s actual profit.</p>
        ${k && eps ? example(`<p>Coca-Cola (${link(k)}) trades at <b>${px(k)}</b> with a P/E of <b>${k.pe.toFixed(1)}</b>, so it earned about <b>$${eps.toFixed(2)}</b> per share last year. ${med ? `The middle (median) P/E in the S&amp;P 500 right now is about <b>${med.toFixed(1)}</b>.` : ''}</p>`) : ''}`;
      },
      quiz: [
        { q: 'A stock costs $60 and earned $3 per share last year. What is its P/E?', a: ['3', '20', '63', '180'], c: 1, why: '60 ÷ 3 = 20: you pay $20 for each $1 of yearly profit.' },
        { q: 'What can a high P/E mean?', a: ['The company lost money', 'Investors expect strong growth, or the stock is pricey', 'The stock pays a big dividend', 'The company is very small'], c: 1, why: 'A high P/E means investors pay a lot per dollar of profit, often because they expect growth.' },
        { q: 'When is comparing P/E ratios most useful?', a: ['Between very different industries', 'Between similar companies', 'Only for ETFs', 'Never'], c: 1, why: 'Different industries naturally have different P/Es, so compare like with like.' },
      ],
    },
    {
      id: 'dividends', icon: '💵', title: 'Dividends',
      body: () => {
        const k = S('KO') || S('PEP');
        const y = k && isNum(k.dividend_yield) ? k.dividend_yield : null;
        return `<p>A <b>dividend</b> is cash a company pays to its shareholders, usually from its profits. Many mature companies, like big drink makers, banks and utilities, pay dividends every quarter. Fast-growing companies often pay none, because they reinvest every dollar to grow.</p>
        <p>The <b>dividend yield</b> shows the yearly dividend as a percentage of the share price:</p>
        <p class="formula">Dividend yield = yearly dividend per share ÷ share price</p>
        <p>To receive a dividend you must own the stock before the <b>ex-dividend date</b>. Buy on or after that day and the payment goes to the seller instead. The money arrives later, on the <b>payment date</b>. The <a href="#/calendar" class="link">Calendar</a> page shows upcoming ex-dividend dates.</p>
        <p>A very high yield can be a warning sign: sometimes the yield looks big only because the price crashed, and the company may cut the dividend. Dividends are never guaranteed. Many investors <b>reinvest</b> dividends, buying more shares, which lets their holdings compound over time.</p>
        ${k && y ? example(`<p>${link(k)} has a dividend yield of about <b>${y.toFixed(2)}%</b>. If you had $1,000 in it, that’s roughly <b>$${(1000 * y / 100).toFixed(0)}</b> a year in dividends (before taxes), as long as the company keeps paying the same amount.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What is a dividend?', a: ['A fee you pay to the broker', 'Cash a company pays to its shareholders', 'A loan from the bank', 'The change in a stock’s price'], c: 1, why: 'Dividends are payments from the company to the people who own its shares.' },
        { q: 'A stock costs $50 and pays $2 a year in dividends. What is its yield?', a: ['2%', '4%', '25%', '50%'], c: 1, why: '2 ÷ 50 = 0.04, which is a 4% yield.' },
        { q: 'To get the next dividend, you must own the stock…', a: ['Before the ex-dividend date', 'On the payment date only', 'For at least 10 years', 'After the ex-dividend date'], c: 0, why: 'Shareholders on record before the ex-dividend date get the payment.' },
      ],
    },
    {
      id: 'risk', icon: '🛡️', title: 'Risk & diversification',
      body: () => {
        const list = sp500().filter((s) => isNum(s.return_1y)).sort((a, b) => b.return_1y - a.return_1y);
        const best = list[0], worst = list[list.length - 1], spy = S('SPY');
        return `<p><b>Risk</b> in investing means you might get back less than you put in, or that the value swings a lot along the way. Every stock carries risk: the company can lose customers, make mistakes, or get hit by bad news. Even great companies can fall 30% or more in a rough year.</p>
        <p><b>Diversification</b> means spreading your money across many investments so that no single one can sink you. If you own 20 or more companies from different industries and countries, a disaster at one of them barely matters. A broad index ETF does this for you in one purchase.</p>
        <p>Diversification can’t remove <b>market risk</b>: when the whole market drops, almost everything falls together. That’s why investors also think about <b>time</b>. Money you need next year shouldn’t be in stocks; money you won’t touch for 10+ years can ride out the dips.</p>
        <p>Remember: higher possible returns usually come with higher risk. Anyone promising big returns with no risk is a red flag.</p>
        ${best && worst && spy ? example(`<p>Over the last year, the best S&amp;P 500 stock, ${link(best)}, moved <b class="up">${pct(best.return_1y, 0)}</b>, while the worst, ${link(worst)}, moved <b class="down">${pct(worst.return_1y, 0)}</b>. The whole basket (${link(spy)}) moved <b>${pct(spy.return_1y)}</b>. Owning everything avoided both extremes.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What does diversification mean?', a: ['Putting all your money in your favorite stock', 'Spreading money across many investments', 'Selling whenever prices fall', 'Only buying cheap stocks'], c: 1, why: 'Spreading money out means one bad investment can’t ruin you.' },
        { q: 'Which risk can diversification NOT remove?', a: ['One company going bankrupt', 'The whole market falling', 'A bad CEO at one company', 'A product recall'], c: 1, why: 'When the whole market drops, most stocks fall together. That’s market risk.' },
        { q: 'Money you need next year is usually better…', a: ['In a single hot stock', 'In safer places than stocks', 'In a leveraged ETF', 'Borrowed to buy more stocks'], c: 1, why: 'Stocks can drop a lot in one year, so short-term money belongs somewhere steadier.' },
      ],
    },
    {
      id: 'charts', icon: '📈', title: 'Reading a price chart',
      body: () => {
        const spy = S('SPY');
        const above = (a, b) => (a > b ? 'above' : 'below');
        return `<p>A price chart shows a stock’s closing price over time. Three ideas help you read one:</p>
        <p><b>Trend.</b> Is the line generally climbing (an uptrend, with higher highs and higher lows), falling (a downtrend), or moving sideways? Zoom out (1Y, 5Y) before reading too much into a few days.</p>
        <p><b>Support and resistance.</b> <i>Support</i> is a price area where the stock stopped falling several times, as if buyers step in there. <i>Resistance</i> is an area where it kept stalling on the way up. These are rough zones, not exact lines, and they break often.</p>
        <p><b>Moving averages.</b> A 50-day moving average is the average of the last 50 closing prices, so it smooths out the noise. A price above its 50- and 200-day averages is often read as a healthy trend; below both, as a weak one. On any stock page, the “Averages &amp; levels” switch draws these lines for you.</p>
        <p>Charts show what <i>happened</i>, not what <i>will</i> happen. They describe how people traded, but they don’t tell you whether the business is good. Many long-term investors look at charts only to avoid buying in a panic or a frenzy.</p>
        ${spy && isNum(spy.sma50) && isNum(spy.sma200) ? example(`<p>${link(spy)} closed at <b>${px(spy)}</b>, ${above(spy.price, spy.sma50)} its 50-day average (${ST.fmtPrice(spy.sma50, 'USD')}) and ${above(spy.price, spy.sma200)} its 200-day average (${ST.fmtPrice(spy.sma200, 'USD')}). Open ${link(spy)} and turn on “Averages &amp; levels” to see them.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What is an uptrend?', a: ['Higher highs and higher lows', 'A stock that went up today', 'A flat line', 'Lower highs and lower lows'], c: 0, why: 'An uptrend climbs in steps: each high and each low is above the previous one.' },
        { q: 'What is a 50-day moving average?', a: ['The highest price in 50 days', 'The average of the last 50 closing prices', 'The price 50 days from now', 'The number of trades per day'], c: 1, why: 'It averages the last 50 closes to smooth out daily noise.' },
        { q: 'What can a chart NOT tell you?', a: ['Where the price has been', 'Whether the business is good', 'The 1-year trend', 'Recent highs and lows'], c: 1, why: 'Charts show past trading. The quality of the business is in its products, profits and debt.' },
      ],
    },
    {
      id: 'value', icon: '🎩', title: 'Value investing basics',
      body: () => {
        const n = S('NKE') || S('KO');
        const off = n && isNum(n.high_52w) && n.high_52w > 0 ? (1 - n.price / n.high_52w) * 100 : null;
        return `<p><b>Value investing</b> is the idea, made famous by Benjamin Graham and Warren Buffett, of buying a business for <i>less than it’s really worth</i>, then being patient. Value investors think like owners of the whole company, not like traders of a ticker.</p>
        <p><b>Moat.</b> A great business has something that protects its profits from competitors, like the water-filled moat around a castle. Examples: a beloved brand, a network everyone uses, low costs no one can match, or customers who find it painful to switch.</p>
        <p><b>Intrinsic value.</b> This is an estimate of what the business is worth, based on the cash it can produce over the years. It’s always a guess, so two careful people can disagree.</p>
        <p><b>Margin of safety.</b> Because your estimate might be wrong, you only buy when the price is well below it. If you think a company is worth $100 a share and you buy at $70, you have a 30% cushion for mistakes or bad luck.</p>
        <p><b>Circle of competence.</b> Stick to businesses you actually understand. If you can’t explain how a company makes money, it’s hard to judge what it’s worth.</p>
        ${n && isNum(off) ? example(`<p>${link(n)} trades at <b>${px(n)}</b>, about <b>${off.toFixed(0)}%</b> below its 52-week high of ${ST.fmtPrice(n.high_52w, n.currency)}. A lower price alone isn’t a margin of safety: a value investor would first ask what the business is worth and whether its moat is still intact.</p>`) : ''}`;
      },
      quiz: [
        { q: 'What is a “moat” in investing?', a: ['A tax on profits', 'Something that protects a company’s profits from competitors', 'A kind of bond', 'A drop in the share price'], c: 1, why: 'A moat (brand, network, low costs…) keeps competitors from taking the company’s profits.' },
        { q: 'You think a stock is worth $100. Which price gives the biggest margin of safety?', a: ['$120', '$100', '$95', '$65'], c: 3, why: 'Buying at $65 leaves a 35% cushion between price and your estimate of value.' },
        { q: 'What is the “circle of competence”?', a: ['Businesses you understand well', 'The top 10 stocks in the S&P 500', 'Stocks your friends own', 'A chart pattern'], c: 0, why: 'Investing inside your circle means sticking to businesses you can actually judge.' },
      ],
    },
    {
      id: 'fees', icon: '🧾', title: 'Fees & expense ratios',
      body: () => {
        const cheap = S('VOO') || S('SPY');
        const dear = Object.values(ST.data().stocks).filter((s) => s.type === 'etf' && isNum(s.expense_ratio) && s.expense_ratio >= 0.7 && s.expense_ratio <= 1.0 && s.etf_group !== 'Leveraged & Inverse (risky)').sort((a, b) => (b.aum || 0) - (a.aum || 0))[0];
        const grow = (er) => 10000 * Math.pow(1 + 0.07 - er / 100, 20);
        return `<p>Fees look tiny, but they come out of your money every single year, and they compound just like returns do.</p>
        <p>The <b>expense ratio</b> is the yearly fee an ETF or mutual fund charges, as a percentage of what you have invested. A 0.03% expense ratio costs $3 a year on $10,000. A 1% ratio costs $100 a year on the same amount, and that gap grows as your money grows.</p>
        <p>Other costs to watch: <b>trading commissions</b> (many brokers now charge none for stocks), the <b>bid-ask spread</b> (the small gap between buying and selling prices, bigger for rarely traded stocks), <b>currency conversion fees</b> when you buy foreign stocks, and <b>taxes</b> on gains and dividends.</p>
        <p>Trading often multiplies these small costs. A higher-fee fund isn’t always bad, but it has to earn its fee by doing better, and most actively managed funds don’t manage that over long periods. When two funds track the same thing, the cheaper one usually wins.</p>
        ${cheap && dear && isNum(cheap.expense_ratio) ? example(`<p>${link(cheap)} charges <b>${cheap.expense_ratio.toFixed(2)}%</b> a year; ${link(dear)} charges <b>${dear.expense_ratio.toFixed(2)}%</b>. Put $10,000 in each and imagine both earn 7% a year before fees for 20 years: you’d end with about <b>$${Math.round(grow(cheap.expense_ratio)).toLocaleString('en-US')}</b> vs <b>$${Math.round(grow(dear.expense_ratio)).toLocaleString('en-US')}</b>. Same market, different fee.</p>`) : ''}`;
      },
      quiz: [
        { q: 'An ETF has a 0.10% expense ratio. What does it cost on $10,000 for a year?', a: ['$1', '$10', '$100', '$1,000'], c: 1, why: '0.10% of $10,000 = $10 a year.' },
        { q: 'Why do small fees matter over 20 years?', a: ['They don’t matter', 'They compound and eat into growth every year', 'They are refunded later', 'They only apply in bad years'], c: 1, why: 'Fees come out every year, so the money they take can’t grow for you.' },
        { q: 'Two funds track the same index. Which usually wins over time?', a: ['The one with the higher fee', 'The one with the lower fee', 'The one with a nicer name', 'They always end up equal'], c: 1, why: 'With the same holdings, the cheaper fund keeps more of the return.' },
      ],
    },
    {
      id: 'mistakes', icon: '🚧', title: 'Common beginner mistakes',
      body: () => {
        const list = sp500().filter((s) => isNum(s.return_1m)).sort((a, b) => b.return_1m - a.return_1m);
        const hot = list[0];
        return `<p>Most beginner mistakes come from emotions, not math. Knowing them in advance makes them easier to avoid.</p>
        <ul class="lesson-list">
          <li><b>Chasing hot stocks.</b> Buying something because it already went up a lot, often right before it cools off.</li>
          <li><b>Panic selling.</b> Selling everything after a drop, which locks in the loss and misses the recovery.</li>
          <li><b>Putting everything in one stock.</b> One bad surprise can wipe out years of savings. Diversify.</li>
          <li><b>Trading too often.</b> Every trade has costs and taxes, and constant checking leads to rushed decisions.</li>
          <li><b>Investing money you’ll need soon.</b> Rent and emergency money shouldn’t be in the stock market.</li>
          <li><b>Following tips blindly.</b> Social-media hype, “guaranteed” returns and pressure to act fast are red flags.</li>
          <li><b>Not knowing what you own.</b> If you can’t explain what the company does and how it makes money, slow down.</li>
          <li><b>Ignoring fees.</b> A 1–2% yearly fee quietly takes a big slice over decades.</li>
        </ul>
        <p>A simple plan helps: decide in advance how much to invest, keep it diversified, add money regularly, and write down <i>why</i> you bought something. The <a href="#/practice" class="link">Practice account</a> is a safe place to make mistakes with fake money first.</p>
        ${hot ? example(`<p>The S&amp;P 500’s best stock over the last month, ${link(hot)}, is up <b class="up">${pct(hot.return_1m)}</b>. Before buying something like that, ask: what does the business earn, and would I still want it if it fell 20% next month?</p>`) : ''}`;
      },
      quiz: [
        { q: 'What is “panic selling”?', a: ['Selling after a big drop out of fear', 'Selling to rebalance once a year', 'Selling a stock you no longer understand', 'Selling to pay for a planned purchase'], c: 0, why: 'Panic selling is driven by fear and often locks in losses just before a recovery.' },
        { q: 'Which is a red flag?', a: ['A diversified index fund', 'A friend promising “guaranteed” big returns', 'A company with steady profits', 'A low-fee ETF'], c: 1, why: 'Nothing in investing is guaranteed. Promises like that are a warning sign.' },
        { q: 'Where is a safe place to try trading as a beginner?', a: ['With your rent money', 'With borrowed money', 'In a practice account with fake money', 'In a single risky stock'], c: 2, why: 'Paper trading lets you learn how markets move without risking real money.' },
      ],
    },
  ];

  // ---------- progress ----------
  const progress = () => { const p = ST.load(K, {}); return p && typeof p === 'object' ? Object.assign({ done: {}, best: {} }, p) : { done: {}, best: {} }; };
  const words = (html) => html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  ST.lessons = { list: LESSONS.map((l) => ({ id: l.id, title: l.title })), words: (id) => { const l = LESSONS.find((x) => x.id === id); return l ? words(l.body().replace(/<div class="lesson-ex">[\s\S]*$/, '')) : 0; } };

  function render($app, arg) {
    const p = progress();
    const l = LESSONS.find((x) => x.id === arg);
    if (!l) return renderIndex($app, p);
    const i = LESSONS.indexOf(l), prev = LESSONS[i - 1], next = LESSONS[i + 1];
    const body = l.body();
    const mins = Math.max(1, Math.round(words(body) / 200));
    $app.innerHTML = `
      <div class="lesson-wrap">
        <div class="crumbs"><a href="#/learn">🎓 Learn</a> › Lesson ${i + 1} of ${LESSONS.length}</div>
        <article class="lesson">
          <header class="lesson-head"><span class="emoji-badge" aria-hidden="true">${l.icon}</span><div><h1>${esc(l.title)}</h1><p class="muted">${mins} min read · then a 3-question quiz${p.done[l.id] ? ' · <span class="up">✓ completed</span>' : ''}</p></div></header>
          <div class="lesson-body">${body}</div>
          <div class="toolbar lesson-coach"><button class="btn coach-ask" type="button" id="askCoach">🎩 Ask the Value Coach about this</button><span class="muted fine">Opens the AI chat with this lesson as the topic.</span></div>
          <section class="quiz" id="quiz" aria-labelledby="quizH">
            <h2 id="quizH">Quick quiz</h2>
            ${l.quiz.map((q, qi) => `<fieldset class="qz" data-q="${qi}"><legend><span class="qn">${qi + 1}</span>${esc(q.q)}</legend>
              <div class="qz-opts">${q.a.map((a, ai) => `<button type="button" class="qz-opt" data-a="${ai}">${esc(a)}</button>`).join('')}</div>
              <p class="qz-why" hidden></p></fieldset>`).join('')}
            <div class="qz-result" id="qzResult" aria-live="polite"></div>
          </section>
          <p class="fine">Educational only, not financial advice. Examples use the site’s latest data and change as prices move.</p>
        </article>
        <nav class="lesson-nav">${prev ? `<a class="btn ghost" href="#/learn/${prev.id}">← ${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a class="btn ghost" href="#/learn/${next.id}">${esc(next.title)} →</a>` : '<a class="btn ghost" href="#/learn">All lessons</a>'}</nav>
      </div>`;
    document.getElementById('askCoach').addEventListener('click', () => ST.askCoach({
      label: l.title, title: 'Lesson: ' + l.title,
      question: `I’m reading the beginner lesson “${l.title}”. Can you explain it simply, with an everyday example?`,
      starters: [`Explain “${l.title}” like I’m 12`, `How would Warren Buffett think about this?`, `What mistakes do beginners make with this?`],
    }));
    const answers = {};
    $app.querySelectorAll('.qz').forEach((fs) => {
      const qi = +fs.dataset.q, q = l.quiz[qi];
      fs.querySelectorAll('.qz-opt').forEach((b) => b.addEventListener('click', () => {
        if (qi in answers) return;
        const ai = +b.dataset.a, ok = ai === q.c;
        answers[qi] = ok;
        fs.classList.add('answered');
        fs.querySelectorAll('.qz-opt').forEach((o) => { o.disabled = true; if (+o.dataset.a === q.c) o.classList.add('right'); });
        if (!ok) b.classList.add('wrong');
        const why = fs.querySelector('.qz-why');
        why.hidden = false; why.className = 'qz-why ' + (ok ? 'ok' : 'no');
        why.innerHTML = `<b>${ok ? '✓ Correct!' : '✗ Not quite.'}</b> ${esc(q.why)}`;
        if (Object.keys(answers).length === l.quiz.length) finish(l, answers);
      }));
    });
  }

  function finish(l, answers) {
    const score = Object.values(answers).filter(Boolean).length;
    const p = progress();
    p.done[l.id] = p.done[l.id] || new Date().toISOString();
    p.best[l.id] = Math.max(p.best[l.id] || 0, score);
    ST.save(K, p);
    const i = LESSONS.indexOf(l), next = LESSONS[i + 1];
    const n = Object.keys(p.done).length;
    document.getElementById('qzResult').innerHTML = `<div class="qz-done"><span class="qz-score">${score}/${l.quiz.length}</span><div><b>${score === 3 ? 'Perfect! 🎉' : score === 2 ? 'Nice work!' : 'Lesson complete'}</b><p class="muted">${n} of ${LESSONS.length} lessons done.${score < 3 ? ' Re-read the lesson and try again anytime.' : ''}</p></div>${next ? `<a class="btn primary" href="#/learn/${next.id}">Next: ${esc(next.title)} →</a>` : '<a class="btn primary" href="#/learn">Back to all lessons</a>'}<button class="btn ghost" type="button" id="qzRetry">Try again</button></div>`;
    document.getElementById('qzRetry').addEventListener('click', () => ST.rerender());
    ST.toast(`✓ Lesson complete: ${l.title}`);
  }

  function renderIndex($app, p) {
    const n = LESSONS.filter((l) => p.done[l.id]).length;
    const nextUp = LESSONS.find((l) => !p.done[l.id]);
    $app.innerHTML = `
      <div class="page-head"><div><h1>🎓 Learn the basics</h1><p>Ten short lessons for beginners, with real examples from the site and a quick quiz at the end of each.</p></div>
        ${nextUp ? `<a class="btn primary" href="#/learn/${nextUp.id}">${n ? 'Continue' : 'Start'}: ${esc(nextUp.title)} →</a>` : ''}</div>
      <div class="learn-progress panel"><div class="lp-top"><b>${n} of ${LESSONS.length} lessons completed</b><span class="muted fine">saved in this browser</span></div><div class="lp-bar" role="progressbar" aria-label="Lessons completed" aria-valuemin="0" aria-valuemax="${LESSONS.length}" aria-valuenow="${n}"><span style="width:${(n / LESSONS.length) * 100}%"></span></div></div>
      <ol class="lesson-grid">${LESSONS.map((l, i) => `<li><a class="lesson-card${p.done[l.id] ? ' done' : ''}" href="#/learn/${l.id}">
        <span class="lc-icon" aria-hidden="true">${l.icon}</span><span class="lc-text"><span class="lc-n">Lesson ${i + 1}</span><b>${esc(l.title)}</b>${p.done[l.id] ? `<span class="lc-score">Quiz ${p.best[l.id] || 0}/3</span>` : ''}</span>
        <span class="lc-check" aria-label="${p.done[l.id] ? 'completed' : 'not done yet'}">${p.done[l.id] ? '✓' : ''}</span></a></li>`).join('')}</ol>
      <p class="fine">Educational only, not financial advice. Want to try things out? Use the <a class="link" href="#/practice">🎮 Practice account</a> with fake money.</p>`;
  }

  ST.registerView('learn', { title: 'Learn', render });
})();
