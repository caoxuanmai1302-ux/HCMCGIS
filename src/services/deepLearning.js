import * as tf from '@tensorflow/tfjs';

function fitMinMaxScaler(values) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min === 0 ? 1e-6 : max - min;
  return { min, max, span };
}

function parsePeriodSeason(periodStr) {
  const str = String(periodStr || '').trim();
  const qMatch = str.match(/^(\d{4})-Q([1-4])$/);
  if (qMatch) {
    const q = Number(qMatch[2]);
    return {
      isSeasonal: true,
      seasonKey: `Q${q}`,
      angle: (2 * Math.PI * (q - 1)) / 4,
    };
  }
  const mMatch = str.match(/^(\d{4})-(\d{2})$/);
  if (mMatch) {
    const m = Math.min(12, Math.max(1, Number(mMatch[2])));
    return {
      isSeasonal: true,
      seasonKey: `M${m}`,
      angle: (2 * Math.PI * (m - 1)) / 12,
    };
  }
  return {
    isSeasonal: false,
    seasonKey: 'Y',
    angle: 0,
  };
}

function clampInput(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.min(5, Math.max(-5, v));
}

function computeMetrics(actual, predicted) {
  const n = Math.min(actual.length, predicted.length);
  if (n === 0) return { mae: 0, rmse: 0, r2: 0 };

  let sumAbs = 0;
  let sumSq = 0;
  let sumActual = 0;
  for (let i = 0; i < n; i++) {
    const err = actual[i] - predicted[i];
    sumAbs += Math.abs(err);
    sumSq += err * err;
    sumActual += actual[i];
  }
  const mae = sumAbs / n;
  const rmse = Math.sqrt(sumSq / n);
  const meanActual = sumActual / n;

  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    ssTot += (actual[i] - meanActual) ** 2;
  }
  const r2 = ssTot < 1e-9 ? 0 : 1 - sumSq / ssTot;
  return {
    mae: Number(mae.toFixed(4)),
    rmse: Number(rmse.toFixed(4)),
    r2: Number(r2.toFixed(4)),
  };
}

async function trainRecurrentModel(
  arch,
  trainX,
  trainY,
  lookback,
  featureDim,
  epochs,
  isShortSeries,
  onEpoch
) {
  const start = performance.now();
  const model = tf.sequential();
  const l2Strength = isShortSeries ? 0.0025 : 0.00015;
  const recReg = tf.regularizers.l2({ l2: l2Strength });
  const denseReg = tf.regularizers.l2({ l2: l2Strength });

  const recurrentConfig = {
    units: isShortSeries ? 14 : 20,
    inputShape: [lookback, featureDim],
    returnSequences: false,
    recurrentInitializer: 'glorotUniform',
    kernelRegularizer: recReg,
    recurrentRegularizer: recReg,
  };

  if (arch === 'LSTM') {
    model.add(tf.layers.lstm(recurrentConfig));
  } else {
    model.add(tf.layers.gru(recurrentConfig));
  }

  model.add(
    tf.layers.dense({
      units: isShortSeries ? 6 : 8,
      activation: 'tanh',
      kernelRegularizer: denseReg,
    })
  );
  model.add(
    tf.layers.dense({
      units: 1,
      activation: 'linear',
      kernelRegularizer: denseReg,
    })
  );

  const lr = isShortSeries ? 0.007 : epochs >= 35 ? 0.0045 : 0.006;
  model.compile({
    optimizer: tf.train.adam(lr),
    loss: tf.losses.huberLoss,
  });

  const xTensor = tf.tensor3d(trainX);
  const yTensor = tf.tensor2d(trainY, [trainY.length, 1]);

  const lossHistory = [];
  const batchSize =
    trainX.length > 500
      ? Math.min(256, Math.max(32, Math.floor(trainX.length / 8)))
      : trainX.length > 64
      ? Math.min(128, Math.max(16, Math.floor(trainX.length / 7)))
      : Math.min(8, Math.max(2, trainX.length));

  let bestScore = Infinity;
  let bestWeights = null;
  const disposeWeights = (weights) => {
    if (weights) {
      weights.forEach((t) => t.dispose());
    }
  };
  const warmupEpochs = Math.min(3, Math.floor(epochs / 4));

  try {
    await model.fit(xTensor, yTensor, {
      epochs,
      batchSize,
      shuffle: true,
      callbacks: {
        onEpochEnd: (epoch, logs) => {
          const lossVal = Number((logs?.loss ?? 0).toFixed(6));
          lossHistory.push(lossVal);
          if (epoch >= warmupEpochs && lossVal < bestScore) {
            bestScore = lossVal;
            disposeWeights(bestWeights);
            bestWeights = model.getWeights().map((w) => w.clone());
          }
          onEpoch(epoch + 1, lossVal);
        },
      },
    });

    if (bestWeights) {
      model.setWeights(bestWeights);
    }
  } finally {
    disposeWeights(bestWeights);
    xTensor.dispose();
    yTensor.dispose();
  }

  return {
    model,
    lossHistory,
    durationMs: Math.round(performance.now() - start),
  };
}

function predictSequence(model, inputs) {
  if (inputs.length === 0) return [];
  return tf.tidy(() => {
    const xTensor = tf.tensor3d(inputs);
    const predTensor = model.predict(xTensor);
    return Array.from(predTensor.dataSync());
  });
}

function computeAnchor(windowVals, unitBaseline, isSeasonal) {
  const windowMean =
    windowVals.reduce((acc, v) => acc + v, 0) / Math.max(1, windowVals.length);
  const wWeight = isSeasonal ? 0.25 : 0.35;
  return wWeight * windowMean + (1 - wWeight) * unitBaseline;
}

function encodeWindowSequence(
  windowVals,
  windowPeriods,
  targetPeriod,
  unitTrainMean,
  cityTrainMean,
  scaler,
  resScale
) {
  const windowMean =
    windowVals.reduce((acc, v) => acc + v, 0) / Math.max(1, windowVals.length);
  const unitStaticContrast = clampInput((unitTrainMean - cityTrainMean) / scaler.span);
  const targetSeason = parsePeriodSeason(targetPeriod);
  const tSin = targetSeason.isSeasonal ? Math.sin(targetSeason.angle) : 0;
  const tCos = targetSeason.isSeasonal ? Math.cos(targetSeason.angle) : 0;

  return windowVals.map((val, idx) => {
    const kSeason = parsePeriodSeason(windowPeriods[idx]);
    return [
      clampInput((val - unitTrainMean) / resScale),
      clampInput((val - windowMean) / resScale),
      unitStaticContrast,
      kSeason.isSeasonal ? Math.sin(kSeason.angle) : 0,
      kSeason.isSeasonal ? Math.cos(kSeason.angle) : 0,
      tSin,
      tCos,
    ];
  });
}

function clampPhysicalBound(targetIndex, value) {
  if (targetIndex === 'ndvi') return Math.min(0.95, Math.max(-0.2, value));
  if (targetIndex === 'tvdi') return Math.min(1, Math.max(0, value));
  return value;
}

function predictFutureStepsBatch(
  model,
  lastWindows,
  futureLabels,
  targetIndex,
  cityTrainMean,
  scaler,
  resScale
) {
  if (lastWindows.length === 0) return [];
  const rollingVals = lastWindows.map((item) => [...item.windowVals]);
  const rollingPeriods = lastWindows.map((item) => [...item.windowPeriods]);
  const unitOutputs = lastWindows.map(() => []);

  for (let s = 0; s < futureLabels.length; s++) {
    const targetPeriod = futureLabels[s];
    const targetSeason = parsePeriodSeason(targetPeriod);

    const anchors = rollingVals.map((vals, u) => {
      const item = lastWindows[u];
      const baseline = targetSeason.isSeasonal
        ? item.seasonBaselines.get(targetSeason.seasonKey) ?? item.unitTrainMean
        : item.unitTrainMean;
      return computeAnchor(vals, baseline, targetSeason.isSeasonal);
    });

    const stepInputs = rollingVals.map((vals, u) =>
      encodeWindowSequence(
        vals,
        rollingPeriods[u],
        targetPeriod,
        lastWindows[u].unitTrainMean,
        cityTrainMean,
        scaler,
        resScale
      )
    );
    const predResiduals = predictSequence(model, stepInputs);

    for (let u = 0; u < rollingVals.length; u++) {
      const item = lastWindows[u];
      const baseline = targetSeason.isSeasonal
        ? item.seasonBaselines.get(targetSeason.seasonKey) ?? item.unitTrainMean
        : item.unitTrainMean;

      let nextRaw = anchors[u] + predResiduals[u] * resScale;
      if (s > 0) {
        nextRaw = 0.92 * nextRaw + 0.08 * baseline;
      }

      const envLow = item.histMin - 0.15 * item.histSpan;
      const envHigh = item.histMax + 0.15 * item.histSpan;
      nextRaw = Math.min(envHigh, Math.max(envLow, nextRaw));
      nextRaw = clampPhysicalBound(targetIndex, nextRaw);

      unitOutputs[u].push(nextRaw);
      rollingVals[u].shift();
      rollingVals[u].push(nextRaw);
      rollingPeriods[u].shift();
      rollingPeriods[u].push(targetPeriod);
    }
  }

  return unitOutputs;
}

function nextPeriodLabels(lastPeriod, count) {
  const mMonth = String(lastPeriod).match(/^(\d{4})-(\d{2})$/);
  if (mMonth) {
    let year = Number(mMonth[1]) || 2026;
    let month = Number(mMonth[2]) || 12;
    const labels = [];
    for (let i = 0; i < count; i++) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      labels.push(`${year}-${String(month).padStart(2, '0')}`);
    }
    return labels;
  }
  if (!lastPeriod.includes('-Q')) {
    let year = Number(lastPeriod) || 2026;
    const labels = [];
    for (let i = 0; i < count; i++) {
      year += 1;
      labels.push(String(year));
    }
    return labels;
  }
  const [yStr, qStr] = lastPeriod.split('-Q');
  let year = Number(yStr) || 2026;
  let quarter = Number(qStr) || 4;
  const labels = [];
  for (let i = 0; i < count; i++) {
    quarter += 1;
    if (quarter > 4) {
      quarter = 1;
      year += 1;
    }
    labels.push(`${year}-Q${quarter}`);
  }
  return labels;
}

export async function runLstmGruTrainingPipeline(records, options, onProgress) {
  const { targetIndex, lookbackWindow, epochs, trainRatio, sourceMode } = options;

  onProgress({ stage: 'preprocessing', epoch: 0, totalEpochs: epochs });

  const periodSet = new Set();
  const unitMap = new Map();

  for (const r of records) {
    const val = r[targetIndex];
    if (!Number.isFinite(val)) continue;
    periodSet.add(r.period);

    let u = unitMap.get(r.districtId);
    if (!u) {
      u = {
        districtId: r.districtId,
        districtName: r.districtName,
        periodSums: new Map(),
      };
      unitMap.set(r.districtId, u);
    }
    const cell = u.periodSums.get(r.period) ?? { sum: 0, count: 0 };
    cell.sum += val;
    cell.count += 1;
    u.periodSums.set(r.period, cell);
  }

  const periods = Array.from(periodSet).sort();
  if (periods.length < lookbackWindow + 4) {
    throw new Error(
      `Chuỗi thời gian quá ngắn (${periods.length} mốc). Cần ít nhất ${lookbackWindow + 4} mốc thời gian.`
    );
  }

  const units = Array.from(unitMap.values()).map((u) => {
    const byPeriod = new Map();
    u.periodSums.forEach((cell, p) => {
      byPeriod.set(p, cell.sum / cell.count);
    });
    return {
      districtId: u.districtId,
      districtName: u.districtName,
      byPeriod,
    };
  });

  const cityPeriodMeans = periods.map((p) => {
    let sum = 0;
    let count = 0;
    for (const u of units) {
      const v = u.byPeriod.get(p);
      if (v !== undefined) {
        sum += v;
        count += 1;
      }
    }
    return count > 0 ? sum / count : 0;
  });

  const splitIdx = Math.max(
    lookbackWindow + 2,
    Math.min(periods.length - 1, Math.round(periods.length * trainRatio))
  );
  const splitPeriod = periods[splitIdx];

  const trainRawPool = [];
  const trainCityFallback =
    cityPeriodMeans.slice(0, splitIdx).reduce((a, b) => a + b, 0) / Math.max(1, splitIdx);

  const unitTrainMeans = new Map();
  const unitSeasonRawMeans = new Map();
  const citySeasonSums = new Map();

  for (const u of units) {
    let uSum = 0;
    let uCount = 0;
    const sSums = new Map();

    for (let t = 0; t < splitIdx; t++) {
      const v = u.byPeriod.get(periods[t]);
      if (v !== undefined) {
        trainRawPool.push(v);
        uSum += v;
        uCount += 1;

        const { seasonKey } = parsePeriodSeason(periods[t]);
        const uCell = sSums.get(seasonKey) ?? { sum: 0, count: 0 };
        uCell.sum += v;
        uCell.count += 1;
        sSums.set(seasonKey, uCell);

        const cCell = citySeasonSums.get(seasonKey) ?? { sum: 0, count: 0 };
        cCell.sum += v;
        cCell.count += 1;
        citySeasonSums.set(seasonKey, cCell);
      }
    }

    unitTrainMeans.set(u.districtId, uCount > 0 ? uSum / uCount : trainCityFallback);
    const sMeans = new Map();
    sSums.forEach((cell, sk) => {
      sMeans.set(sk, cell.sum / cell.count);
    });
    unitSeasonRawMeans.set(u.districtId, sMeans);
  }

  const cityTrainMean =
    trainRawPool.length > 0
      ? trainRawPool.reduce((a, b) => a + b, 0) / trainRawPool.length
      : trainCityFallback;

  const citySeasonMeans = new Map();
  citySeasonSums.forEach((cell, sk) => {
    citySeasonMeans.set(sk, cell.sum / cell.count);
  });

  const getUnitSeasonBaseline = (districtId, seasonKey) => {
    const rawMap = unitSeasonRawMeans.get(districtId);
    if (rawMap && rawMap.has(seasonKey)) {
      return rawMap.get(seasonKey);
    }
    const uMean = unitTrainMeans.get(districtId) ?? cityTrainMean;
    const cSeason = citySeasonMeans.get(seasonKey) ?? cityTrainMean;
    return uMean + (cSeason - cityTrainMean);
  };

  const scaler = fitMinMaxScaler(
    trainRawPool.length > 0 ? trainRawPool : cityPeriodMeans.slice(0, splitIdx)
  );

  // Use RMS (standard deviation) of residuals instead of max outlier so 1 noisy pixel cannot shrink targets to 0
  let sqResSum = 0;
  let resCount = 0;
  for (const u of units) {
    const uMean = unitTrainMeans.get(u.districtId) ?? cityTrainMean;
    for (let t = 0; t < splitIdx; t++) {
      const v = u.byPeriod.get(periods[t]);
      if (v !== undefined) {
        const pSeason = parsePeriodSeason(periods[t]);
        const baseline = pSeason.isSeasonal
          ? getUnitSeasonBaseline(u.districtId, pSeason.seasonKey)
          : uMean;
        const diff = v - baseline;
        sqResSum += diff * diff;
        resCount += 1;
      }
    }
  }
  const stdTrainRes = resCount > 0 ? Math.sqrt(sqResSum / resCount) : scaler.span * 0.25;
  const resScale = Math.max(stdTrainRes, scaler.span * 0.08, 0.05);

  const trainX = [];
  const trainY = [];
  const trainAnchors = [];
  const trainMeta = [];

  const testX = [];
  const testActual = [];
  const testAnchors = [];
  const testMeta = [];

  for (let t = lookbackWindow; t < periods.length; t++) {
    const isTrain = t < splitIdx;
    const targetPeriod = periods[t];
    const targetSeason = parsePeriodSeason(targetPeriod);
    const windowPeriods = periods.slice(t - lookbackWindow, t);

    for (const u of units) {
      const yRaw = u.byPeriod.get(targetPeriod);
      if (yRaw === undefined) continue;
      const uMean = unitTrainMeans.get(u.districtId) ?? cityTrainMean;
      const uBaseline = targetSeason.isSeasonal
        ? getUnitSeasonBaseline(u.districtId, targetSeason.seasonKey)
        : uMean;

      const windowVals = [];
      let complete = true;
      for (let k = t - lookbackWindow; k < t; k++) {
        const wRaw = u.byPeriod.get(periods[k]);
        if (wRaw === undefined) {
          complete = false;
          break;
        }
        windowVals.push(wRaw);
      }
      if (!complete) continue;

      const anchor = computeAnchor(windowVals, uBaseline, targetSeason.isSeasonal);
      const seq = encodeWindowSequence(
        windowVals,
        windowPeriods,
        targetPeriod,
        uMean,
        cityTrainMean,
        scaler,
        resScale
      );

      if (isTrain) {
        trainX.push(seq);
        trainY.push((yRaw - anchor) / resScale);
        trainAnchors.push(anchor);
        trainMeta.push({ periodIdx: t });
      } else {
        testX.push(seq);
        testActual.push(yRaw);
        testAnchors.push(anchor);
        testMeta.push({ periodIdx: t });
      }
    }
  }

  if (trainX.length < 2 || testX.length < 1) {
    throw new Error(
      'Không đủ chuỗi liên tục để chia tập Train/Test theo cửa sổ trễ đã chọn. Hãy giảm Lookback Window.'
    );
  }

  const featureDim = 7;
  const isShortSeries = periods.length <= 15;

  const lstmTrain = await trainRecurrentModel(
    'LSTM',
    trainX,
    trainY,
    lookbackWindow,
    featureDim,
    epochs,
    isShortSeries,
    (ep, loss) => onProgress({ stage: 'lstm', epoch: ep, totalEpochs: epochs, loss })
  );

  const gruTrain = await trainRecurrentModel(
    'GRU',
    trainX,
    trainY,
    lookbackWindow,
    featureDim,
    epochs,
    isShortSeries,
    (ep, loss) => onProgress({ stage: 'gru', epoch: ep, totalEpochs: epochs, loss })
  );

  onProgress({ stage: 'evaluating', epoch: epochs, totalEpochs: epochs });

  const formatOutputValue = (v) => {
    const bounded = clampPhysicalBound(targetIndex, v);
    if (targetIndex === 'ndvi' || targetIndex === 'tvdi') {
      return Number(bounded.toFixed(4));
    }
    return Number(bounded.toFixed(2));
  };

  const lstmTrainPred = predictSequence(lstmTrain.model, trainX).map((res, idx) =>
    formatOutputValue(trainAnchors[idx] + res * resScale)
  );
  const gruTrainPred = predictSequence(gruTrain.model, trainX).map((res, idx) =>
    formatOutputValue(trainAnchors[idx] + res * resScale)
  );

  const lstmTestPred = predictSequence(lstmTrain.model, testX).map((res, idx) =>
    formatOutputValue(testAnchors[idx] + res * resScale)
  );
  const gruTestPred = predictSequence(gruTrain.model, testX).map((res, idx) =>
    formatOutputValue(testAnchors[idx] + res * resScale)
  );

  const lstmEval = computeMetrics(testActual, lstmTestPred);
  const gruEval = computeMetrics(testActual, gruTestPred);

  const lstmPeriodSums = new Array(periods.length).fill(0);
  const gruPeriodSums = new Array(periods.length).fill(0);
  const predPeriodCounts = new Array(periods.length).fill(0);

  for (let i = 0; i < trainMeta.length; i++) {
    const pIdx = trainMeta[i].periodIdx;
    lstmPeriodSums[pIdx] += lstmTrainPred[i];
    gruPeriodSums[pIdx] += gruTrainPred[i];
    predPeriodCounts[pIdx] += 1;
  }
  for (let i = 0; i < testMeta.length; i++) {
    const pIdx = testMeta[i].periodIdx;
    lstmPeriodSums[pIdx] += lstmTestPred[i];
    gruPeriodSums[pIdx] += gruTestPred[i];
    predPeriodCounts[pIdx] += 1;
  }

  const futureSteps = 4;
  const latestPeriod = periods[periods.length - 1];
  const futureLabels = nextPeriodLabels(latestPeriod, futureSteps);
  const activeUnits = units.filter((u) => u.byPeriod.has(latestPeriod));
  const unitsToForecast = activeUnits.length > 0 ? activeUnits : units;
  const lastWindowPeriods = periods.slice(periods.length - lookbackWindow);

  const lastWindows = unitsToForecast.map((u) => {
    const uMean = unitTrainMeans.get(u.districtId) ?? cityTrainMean;
    const fallbackVal =
      u.byPeriod.get(latestPeriod) ?? cityPeriodMeans[cityPeriodMeans.length - 1];
    const windowVals = [];
    for (let k = periods.length - lookbackWindow; k < periods.length; k++) {
      windowVals.push(u.byPeriod.get(periods[k]) ?? fallbackVal);
    }

    const seasonBaselines = new Map();
    for (const fLabel of futureLabels) {
      const fSeason = parsePeriodSeason(fLabel);
      seasonBaselines.set(
        fSeason.seasonKey,
        fSeason.isSeasonal ? getUnitSeasonBaseline(u.districtId, fSeason.seasonKey) : uMean
      );
    }

    const allUnitVals = [];
    for (const p of periods) {
      const v = u.byPeriod.get(p);
      if (v !== undefined) allUnitVals.push(v);
    }
    const histMin = allUnitVals.length > 0 ? Math.min(...allUnitVals) : fallbackVal;
    const histMax = allUnitVals.length > 0 ? Math.max(...allUnitVals) : fallbackVal;
    const histSpan = Math.max(histMax - histMin, scaler.span * 0.15);

    return {
      windowVals,
      windowPeriods: lastWindowPeriods,
      unitTrainMean: uMean,
      seasonBaselines,
      histMin,
      histMax,
      histSpan,
    };
  });

  const lstmUnitFutures = predictFutureStepsBatch(
    lstmTrain.model,
    lastWindows,
    futureLabels,
    targetIndex,
    cityTrainMean,
    scaler,
    resScale
  ).map((steps) => steps.map((v) => formatOutputValue(v)));

  const gruUnitFutures = predictFutureStepsBatch(
    gruTrain.model,
    lastWindows,
    futureLabels,
    targetIndex,
    cityTrainMean,
    scaler,
    resScale
  ).map((steps) => steps.map((v) => formatOutputValue(v)));

  const series = [];
  for (let i = 0; i < periods.length; i++) {
    const isTrain = i < splitIdx;
    const cnt = predPeriodCounts[i];
    series.push({
      period: periods[i],
      actual: formatOutputValue(cityPeriodMeans[i]),
      lstm: cnt > 0 ? formatOutputValue(lstmPeriodSums[i] / cnt) : null,
      gru: cnt > 0 ? formatOutputValue(gruPeriodSums[i] / cnt) : null,
      split: isTrain ? 'train' : 'test',
    });
  }

  for (let f = 0; f < futureSteps; f++) {
    const lstmAvg =
      lstmUnitFutures.reduce((acc, uSteps) => acc + uSteps[f], 0) /
      Math.max(1, lstmUnitFutures.length);
    const gruAvg =
      gruUnitFutures.reduce((acc, uSteps) => acc + uSteps[f], 0) /
      Math.max(1, gruUnitFutures.length);
    series.push({
      period: futureLabels[f],
      actual: null,
      lstm: formatOutputValue(lstmAvg),
      gru: formatOutputValue(gruAvg),
      split: 'future',
    });
  }

  const districtForecasts = unitsToForecast.map((u, idx) => ({
    districtId: u.districtId,
    districtName: u.districtName,
    latestActual: formatOutputValue(
      u.byPeriod.get(latestPeriod) ?? cityPeriodMeans[cityPeriodMeans.length - 1]
    ),
    lstmNext: lstmUnitFutures[idx][0],
    gruNext: gruUnitFutures[idx][0],
  }));

  lstmTrain.model.dispose();
  gruTrain.model.dispose();

  const lstmMetrics = {
    model: 'LSTM',
    mae: lstmEval.mae,
    rmse: lstmEval.rmse,
    r2: lstmEval.r2,
    trainLossFinal: lstmTrain.lossHistory[lstmTrain.lossHistory.length - 1] ?? 0,
    lossHistory: lstmTrain.lossHistory,
    trainingDurationMs: lstmTrain.durationMs,
  };

  const gruMetrics = {
    model: 'GRU',
    mae: gruEval.mae,
    rmse: gruEval.rmse,
    r2: gruEval.r2,
    trainLossFinal: gruTrain.lossHistory[gruTrain.lossHistory.length - 1] ?? 0,
    lossHistory: gruTrain.lossHistory,
    trainingDurationMs: gruTrain.durationMs,
  };

  return {
    id: `run-${targetIndex}-${Date.now()}`,
    targetIndex,
    createdAt: new Date().toISOString(),
    sourceMode,
    lookbackWindow,
    epochs,
    trainRatio,
    splitPeriod,
    lstmMetrics,
    gruMetrics,
    series,
    districtForecasts,
  };
}
