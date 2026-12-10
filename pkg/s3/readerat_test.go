package s3

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/stretchr/testify/require"
)

func TestParseURL(t *testing.T) {
	t.Run("happy path", func(t *testing.T) {
		bucket, key, err := ParseURL("s3://my-bucket/path/to/object.mp4")
		require.NoError(t, err)
		require.Equal(t, "my-bucket", bucket)
		require.Equal(t, "path/to/object.mp4", key)
	})

	t.Run("simple key", func(t *testing.T) {
		bucket, key, err := ParseURL("s3://b/k")
		require.NoError(t, err)
		require.Equal(t, "b", bucket)
		require.Equal(t, "k", key)
	})

	t.Run("missing scheme", func(t *testing.T) {
		_, _, err := ParseURL("/just/a/path")
		require.Error(t, err)
	})

	t.Run("missing key", func(t *testing.T) {
		_, _, err := ParseURL("s3://only-bucket")
		require.Error(t, err)
	})

	t.Run("empty key", func(t *testing.T) {
		_, _, err := ParseURL("s3://bucket/")
		require.Error(t, err)
	})

	t.Run("missing bucket", func(t *testing.T) {
		_, _, err := ParseURL("s3:///key")
		require.Error(t, err)
	})
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestReadRange(t *testing.T) {
	payload := "0123456789abcdef"
	var gotRange string
	client := s3.New(s3.Options{
		Region:       "us-east-1",
		BaseEndpoint: aws.String("https://s3.invalid"),
		UsePathStyle: true,
		Credentials:  credentials.NewStaticCredentialsProvider("test", "test", ""),
		HTTPClient: &http.Client{
			Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				gotRange = req.Header.Get("Range")
				return &http.Response{
					StatusCode:    http.StatusPartialContent,
					Body:          io.NopCloser(strings.NewReader(payload[4:10])),
					ContentLength: 6,
					Header:        make(http.Header),
				}, nil
			}),
		},
	})

	buf := make([]byte, 6)
	n, err := ReadRange(context.Background(), client, "bucket", "blobs/test.mp4", 4, buf)
	require.NoError(t, err)
	require.Equal(t, 6, n)
	require.Equal(t, "456789", string(buf))
	require.Equal(t, "bytes=4-9", gotRange)

	_, err = ReadRange(context.Background(), client, "bucket", "blobs/test.mp4", -1, buf)
	require.Error(t, err)
}
