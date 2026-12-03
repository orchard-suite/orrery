package main

import (
	"context"
	"fmt"
	"math"
	"strconv"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

// podMetricsGVR is the cluster's resource metrics API: each pod's memory and
// CPU now, as the metrics server last sampled them.
var podMetricsGVR = schema.GroupVersionResource{Group: "metrics.k8s.io", Version: "v1beta1", Resource: "pods"}

// The outputs a starter reports on every run whose job it can measure: the
// most memory and CPU its pod used at any pass, summed over its containers.
const (
	OutputPeakMemory = "peak_memory_bytes"
	OutputPeakCPU    = "peak_cpu_millicores"
)

// Usage is what one try's pod used when the cluster last sampled it.
type Usage struct {
	MemoryBytes   int64
	CPUMillicores int64
}

// usageIn reads the resource metrics of the pods in a namespace under a
// selector, keyed by run and try as the pods' labels runKey and tryKey name
// them. A cluster that serves no resource metrics, or does not let the
// starter read them, answers nothing and no error: a run's peak is a view,
// and its job runs the same without it.
func usageIn(ctx context.Context, metrics dynamic.Interface, ns, selector, runKey, tryKey string) (map[string]Usage, error) {
	if metrics == nil {
		return nil, nil
	}
	list, err := metrics.Resource(podMetricsGVR).Namespace(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if apierrors.IsNotFound(err) || apierrors.IsForbidden(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("pod metrics in %s: %w", ns, err)
	}
	out := map[string]Usage{}
	for i := range list.Items {
		pod := &list.Items[i]
		l := pod.GetLabels()
		if _, err := strconv.Atoi(l[tryKey]); err != nil || l[runKey] == "" {
			continue
		}
		key := l[runKey] + "/" + l[tryKey]
		u := out[key]
		containers, _, _ := unstructured.NestedSlice(pod.Object, "containers")
		for _, c := range containers {
			m, _ := c.(map[string]any)
			memory, _, _ := unstructured.NestedString(m, "usage", "memory")
			cpu, _, _ := unstructured.NestedString(m, "usage", "cpu")
			if q, err := resource.ParseQuantity(memory); err == nil {
				u.MemoryBytes += q.Value()
			}
			if q, err := resource.ParseQuantity(cpu); err == nil {
				u.CPUMillicores += q.MilliValue()
			}
		}
		out[key] = u
	}
	return out, nil
}

// peaks is the part of a run's report that raises its peak outputs to what
// its pod uses now, for each that it passes; nil when neither does.
func peaks(held map[string]any, now *Usage) map[string]any {
	if now == nil {
		return nil
	}
	var out map[string]any
	for name, value := range map[string]int64{OutputPeakMemory: now.MemoryBytes, OutputPeakCPU: now.CPUMillicores} {
		if value <= 0 || float64(value) <= heldNumber(held[name]) {
			continue
		}
		if out == nil {
			out = map[string]any{}
		}
		out[name] = value
	}
	return out
}

// heldNumber is an output the hub holds as a number, or minus infinity.
func heldNumber(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int64:
		return float64(n)
	case int:
		return float64(n)
	}
	return math.Inf(-1)
}
